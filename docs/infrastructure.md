# Infrastructure

This page describes what the CDK app deploys, how a release reaches the site, how it's tested and how to roll back. The source of truth is the code in [`src/`](../src). If you change the infrastructure, update this page in the same PR.

- **App entry point:** [`src/main.ts`](../src/main.ts)
- **Stacks:**
  - `KenilworthfordWebsite` ([`WebsiteStack`](../src/website-stack/index.ts)), in `eu-west-2`
  - `KenilworthfordWebsiteFailover` ([`FailoverStack`](../src/website-stack/failover-stack.ts)), in `eu-west-1`: a copy of the site's bucket, which the distribution falls back to
  - for a stage with a domain, `KenilworthfordWebsiteCertificate` ([`CertificateStack`](../src/website-stack/certificate-stack.ts)), in `us-east-1`
- **Environments:** `development` and `production`, deployed by GitHub Actions to the River Levels Dev (397002077817) and River Levels Prod (851725533908) accounts, alongside the river-levels API

## Architecture

```mermaid
flowchart LR
  viewer["Browser"]

  subgraph aws["AWS · KenilworthfordWebsite stack · eu-west-2"]
    direction LR
    cdn["CloudFront<br/>distribution"]
    router["CloudFront Function<br/>version-router<br/>(viewer request)"]
    bucket[("S3 site-bucket (private)<br/>2.0.0/ · 2.0.1/ · 2.1.0/ …")]
    deploy["BucketDeployments<br/>deploy-assets · deploy-service-worker<br/>deploy-manifest · deploy-pages"]
  end

  subgraph failover["AWS · KenilworthfordWebsiteFailover stack · eu-west-1"]
    direction LR
    failoverBucket[("S3 site-bucket (private)<br/>same release folders")]
    failoverDeploy["BucketDeployments<br/>(the same four)"]
  end

  api["river-levels API<br/>api.kenilworthford.com"]

  viewer -- "GET /chart.html" --> cdn
  cdn --> router
  router -- "/2.1.0/chart.html" --> cdn
  cdn -- "origin group: primary" --> bucket
  cdn -. "fallback on 403, 404, 5xx<br/>or no connection" .-> failoverBucket
  deploy -- "upload release folder" --> bucket
  failoverDeploy -- "upload release folder" --> failoverBucket
  viewer -- "GET /status, /chart<br/>POST, DELETE /push/subscriptions<br/>(apiEndpoint from config.js)" --> api
```

| Resource | Construct ID | Notes |
| --- | --- | --- |
| S3 bucket | `site-bucket` | Private, S3-managed encryption, SSL only. Retained if the stack is deleted, as it holds every release. |
| Bucket deployments | `deploy-assets`, `deploy-service-worker`, `deploy-manifest`, `deploy-pages` | Upload the release to `<version>/`, one per Cache-Control setting (below). They never prune and keep their files when replaced, so earlier releases stay. |
| CloudFront Function | `version-router` | Rewrites each request to the active release's folder ([`version-router.ts`](../src/website-stack/version-router.ts)). Depends on every deployment, so it only switches once the release is uploaded. |
| CloudFront distribution | `distribution` | An origin group: the bucket, falling back to the failover bucket (below). Origin access control to each, `CachingOptimized`, managed security headers, HTTP/2 and 3, `PriceClass_100`, HTTPS redirect. Serves the stage's domain, if it has one. |
| Failover S3 bucket | `site-bucket` (failover stack) | In eu-west-1. Set up like the main bucket, and gets the same four deployments. Retained if the stack is deleted. |
| ACM certificate | `certificate` (certificate stack) | The stage's domain, validated by DNS. In us-east-1, as CloudFront requires. |

Outputs: `DistributionDomainName`, `DistributionId`, `BucketName`, `Version`, and `SiteDomain` for a stage with a domain. The failover stack outputs its `BucketName`.

### Regional failover

The distribution's origin is an origin group. Requests go to the eu-west-2 bucket, and to the eu-west-1 bucket when the first can't be reached, times out, or answers 403, 404, 500, 502, 503 or 504 (`FALLBACK_STATUS_CODES` in [`src/website-stack/index.ts`](../src/website-stack/index.ts)). A missing file is a 403 from S3, as the distribution can't list the bucket, so a lost file or a broken bucket policy falls back too. A wrong URL costs one extra request to the failover bucket, and still returns its 403.

- **Same files in both:** both stacks add their bucket and deployments with `addReleaseBucket()` ([`release-bucket.ts`](../src/website-stack/release-bucket.ts)). The website stack depends on the failover stack, so `cdk deploy --all` uploads the release to eu-west-1 first, and the router only switches once both buckets have it. If the failover stack's deploy fails, the website stack isn't deployed, and the previous release stays live.
- **Reading the failover bucket:** the website stack reads the failover bucket's name from the failover stack's output (a weak cross-region reference, like the certificate's), and imports it. Naming the distribution in the failover bucket's policy would make each stack depend on the other, so the policy lets any CloudFront distribution in the account read it, with an `ArnLike` condition on `arn:aws:cloudfront::<account>:distribution/*`. The site's files are public anyway. The main bucket's policy names the distribution.
- **Older releases:** only releases deployed since the failover stack was added are in the failover bucket. Rolling back by re-running an old release's deploy job uploads it to both. `?version=` previews of older releases only work from the main bucket.
- **Bootstrapping:** both river-levels accounts are CDK-bootstrapped in eu-west-1 by endor-infrastructure (`accounts/river-levels-{dev,prod}/cdk_bootstrap.tf`), and the deploy roles can assume the bootstrap roles in any region.

To check the failover on development, add a statement to the main bucket's policy that denies `cloudfront.amazonaws.com` `s3:GetObject`, check that `dev.kenilworthford.com` still loads, then remove the statement.

### Domains

| Stage | Domain |
| --- | --- |
| `development` | `dev.kenilworthford.com` |
| `production` | `kenilworthford.com`, moved from the old distribution in the management account without a gap (below) |

The domains come from `siteDomain()` in [`src/stage.ts`](../src/stage.ts). Their hosted zones are in the management account, managed by endor-infrastructure, so DNS is split:

- **This app** requests the certificate and adds the domain to the distribution. The website stack reads the certificate's ARN from the certificate stack's output (a weak cross-region reference, `Fn::GetStackOutput`).
- **endor-infrastructure** holds the certificate's validation CNAME and the A/AAAA alias records that point the domain at the distribution.

ACM gives the same validation record each time for a domain in an account, so add it to endor-infrastructure before the first deploy, and the certificate is issued straight away. Until the record exists, the certificate stack's deploy waits for validation. To find the record for a new domain, request a certificate for it in the account's us-east-1 with `aws acm request-certificate --validation-method DNS`, read its `DomainValidationOptions`, then delete it.

A domain can only be on one CloudFront distribution at a time. To move one here from another distribution:

- **With a gap** (as for development): remove it from the other distribution, wait until that distribution is deleted, then deploy.
- **Without a gap** (for production):
  1. Set `pendingMove` on the stage's domain and deploy. The distribution gets the certificate but not the domain.
  2. In endor-infrastructure, add a TXT record with the distribution's domain name as its value. It authorizes the move from another account. Its name is `_.<domain>` for an apex domain, such as `_.kenilworthford.com`, and `_<domain>` for a subdomain, such as `_www.kenilworthford.com`.
  3. In the stage's account, get the distribution's ETag with `aws cloudfront get-distribution --id <id>`, then run `aws cloudfront update-domain-association --domain <domain> --target-resource DistributionId=<id> --if-match <etag>`. CloudFront moves the domain while the other distribution is still enabled, and serves it from this distribution straight away, even before DNS changes, because it routes by host name. Don't use `associate-alias`, which needs the other distribution disabled first.
  4. Remove `pendingMove` and deploy. Point the A/AAAA records at the distribution, and remove the TXT record.

### Bucket layout and caching

The site is built into `dist/site/<version>/` ([`site/webpack.prod.js`](../site/webpack.prod.js)), and every URL in it is absolute under `/<version>/`, so a release is a self-contained folder:

| Files | Cache-Control | Why |
| --- | --- | --- |
| `<version>/assets/*` | `public, max-age=31536000, immutable` | Hashed file names |
| `<version>/sw.js`, `<version>/manifest.webmanifest` | `no-cache` | A new release's service worker and manifest are picked up straight away |
| Everything else, including `<version>/config.js` | `public, max-age=300` | Pages |

`config.js` isn't built. The deploy writes it from [`src/stage.ts`](../src/stage.ts) (`apiEndpoint` and `vapidPublicKey`), so the same build deploys to every stage, and a rollback rolls it back too.

### Web push notifications

The home page's "Get notified" section offers two ways to hear about the ford's state changes (flooded, impassable, passable again): a "Notify me on this device" control and a link to follow @kenilworthford on X, which river-levels posts the same announcements to. The control ([`site/src/js/notify.js`](../site/src/js/notify.js)) subscribes the browser to river-levels' ford announcements, and is hidden where the stage doesn't offer notifications; the X link always shows.

1. It asks for notification permission, then subscribes through the service worker's `PushManager` with the stage's VAPID public key from `config.js`.
2. It POSTs `PushSubscription.toJSON()` to `<apiEndpoint>/push/subscriptions`, and DELETEs `{endpoint}` there to stop. On each visit it POSTs an existing subscription again, so one the API dropped is stored again.
3. river-levels sends each announcement as a web push message. The service worker shows it ([`site/src/js/push-sw.js`](../site/src/js/push-sw.js)), and a click focuses or opens the site. It also refreshes the cached status (see below).

The production build adds `push-sw.js` to `assets/` with a hashed name, and the Workbox service worker loads it with `importScripts`. The dev server serves it as `sw.js`. The VAPID public keys are in `src/stage.ts`: the private keys are in river-levels' SSM parameter `/river-levels/vapid-keys`, one pair per stage. `pushNotificationsEnabled()` in `src/stage.ts` turns them on per stage, and they're on in every stage. Turning a stage off leaves its `config.js` without a key, so the control stays hidden. On an iPhone or iPad, notifications need the site added to the Home Screen (iOS 16.4 or later), and the control says so.

### Cached API responses

The pages keep the API's last responses in the browser's Cache Storage, in the `api-responses` cache ([`site/src/js/api-cache.js`](../site/src/js/api-cache.js)). The pages cache them, not Workbox, because only the page knows the API's endpoint, from `config.js`, and it's on another origin.

- **Home page:** shows the cached status straight away, then the network's when it answers. If the network fails, the cached status stays. The page shows the reading's age, and shows "Unavailable" once it's over 3 hours old, so an old status can't pass for a current one.
- **Chart:** loads from the network first (8-second timeout), then falls back to the cached data. With neither, it says it couldn't load the data.
- **Push:** a push message carries only the new state, so the service worker fetches each cached `/status` URL again and tells open pages to show it. A page opened from the notification then shows the new state without waiting for the network.
- **Refreshing:** the home page fetches the status every 15 minutes while it's visible, and again when it's shown after more than a minute, when it comes back from the back/forward cache, and when the browser comes back online. Browsers pause or slow timers in hidden pages, so it doesn't rely on them then. It updates the reading's age every minute.

### App badge and manifest

While the ford is flooded or impassable, the installed app's icon shows a dot (the Badging API: Android, desktop Chrome and Edge, and iOS 16.4 or later from the Home Screen). The service worker sets or clears it from each push's `state`, and the home page sets or clears it from each status it fetches, so a missed push doesn't leave it wrong. A reading over 3 hours old clears it.

The manifest ([`site/src/manifest.webmanifest`](../site/src/manifest.webmanifest)) has a shortcut to the chart and two screenshots for the install prompt, `narrow` and `wide`. After a design change, take them again with `npx projen site:screenshots` (after `npx projen site:build`), and commit `site/src/images/screenshot-*.png`. Its `background_color` stays white: a manifest can't follow the system's colour scheme, so the splash screen is white in dark mode too.

### Version router

| Request | Served from |
| --- | --- |
| `/`, `/chart.html`, `/sw.js`, `/config.js` | `/<active>/index.html`, `/<active>/chart.html`, … |
| `/2.1.0/assets/app.1a2b.js` (already versioned) | Unchanged, so a page loaded before a switch keeps loading its own assets |
| `/?version=2.0.9` | `/2.0.9/index.html`, to preview any release in the bucket |

CloudFront caches by the rewritten path, so switching release needs no invalidation.

## Releases

```mermaid
flowchart LR
  merge["Merge to main"] --> release["release job<br/>bump · build · test<br/>tag vX.Y.Z"]
  release --> dev["deploy_development<br/>cdk deploy + smoke test"]
  dev --> prod["deploy_production<br/>cdk deploy + smoke test"]
```

1. Each merge to `main` runs the `release` workflow. Its version comes from the conventional commit types since the last tag (`fix` patch, `feat` minor), starting at 2.0.0.
2. The release job bumps `package.json`, runs `npx projen build`, which builds the site as that version before synthesizing and testing, and uploads `dist/` (with `releasetag.txt` and `site/<version>/`) as the build artifact.
3. Each deploy job downloads that artifact, so it deploys exactly what was tested, assumes the environment's `AWS_DEPLOYMENT_ROLE_ARN` role, and runs `yarn deploy` with `STAGE` set. That runs `cdk deploy --all`, then the smoke test. Production only runs once development passes.

The deploy roles, `github/kenilworthford-website-provisioning`, are in endor-infrastructure (`accounts/river-levels-{dev,prod}/iam_github_kenilworthford_website.tf`). They trust this repo's `development` and `production` GitHub environments, and can only assume the accounts' CDK bootstrap roles.

## Testing

| Test | Where | Catches |
| --- | --- | --- |
| Version router | [`test/website-stack/version-router.spec.ts`](../test/website-stack/version-router.spec.ts) | Runs the generated function code: routing, passthrough of versioned paths, preview validation |
| Stack | [`test/website-stack/index.spec.ts`](../test/website-stack/index.spec.ts) | Private bucket, OAC, version folder, no pruning, Cache-Control per file type, router depends on every deployment, the failover bucket gets the same release and only CloudFront can read it, the origin group falls back to it on the right status codes |
| Site build | [`test/site/build-output.spec.ts`](../test/site/build-output.spec.ts) | Every file the pages, manifest and service worker refer to is in the release, nothing refers to another release, the offline page is precached and only shown when the network fails, the service worker imports the push handlers, the manifest's screenshots are the sizes it gives |
| Browser | [`test/browser/`](../test/browser) | Runs the site build in Chromium (Playwright), served by a local server that runs the real version router and serves canned API responses: the home page shows the API's status, every page loads once the service worker controls it, offline it serves visited pages from the cache and the offline page for the rest, "Notify me" sends the subscription to the API and deletes it (with a fake `PushManager`), the home page and chart show the API's last cached responses when it's slow or down, a push refreshes the cached status, the home page fetches the status every 15 minutes while visible and when shown again but not while hidden, the page and a push set the app badge while the ford is flooded, every page follows the system's light or dark mode, and nothing scrolls sideways on a 320px screen |
| Smoke test checks | [`test/smoke-test/checks.spec.ts`](../test/smoke-test/checks.spec.ts) | The post-deploy checks themselves, against a fake site |
| Version and stage | [`test/version.spec.ts`](../test/version.spec.ts), [`test/stage.spec.ts`](../test/stage.spec.ts) | Version resolution and validation, API endpoint and VAPID public key per stage |
| **Post-deploy smoke test** | [`src/smoke-test/`](../src/smoke-test) | Run by `yarn deploy` against the live distribution. Waits up to 5 minutes for `/` to serve the release, then checks every asset it references, every page, `?version=` previews, `config.js`'s endpoint and VAPID public key, and the service worker's and manifest's headers |

`npx projen build` runs everything except the smoke test, which needs a deployment. Run it on its own after a deploy with `npx projen smoke-test`. Run the browser tests on their own with `npx projen test:browser`, after `npx projen site:build`. A failure leaves a Playwright trace in `test-reports/browser/`.

## Rollback

Every release stays in the bucket.

- **Preview** any release without changing the site: `https://<site>/?version=2.0.9`.
- **Roll back** by opening the earlier release's workflow run and re-running only its deploy job (**Re-run this job** on `Deploy to Production`). That redeploys the release's own artifact, while its artifact is still retained. Don't use **Re-run all jobs**: the release job finds the tag already exists, and skips the deploys.
- Otherwise, revert the change and let the next release deploy it.

Either way, a deploy only uploads files the bucket may already have, and changes which folder the router serves.

## Local development

```sh
npx projen site:serve    # webpack dev server with canned API responses, http://localhost:8080
npx projen build         # site build, synth, tests, lint
```

Deploying from a laptop (`npx projen deploy`) needs credentials for a river-levels account, and deploys `0.0.0` unless `VERSION` is set and built.

## Earlier setup

The old setup in the management account is retired. Its 1.x releases are kept, private, in `prod-kenilworthford-website-eu-west-2-238573916854` (endor-infrastructure `applications/prod-kenilworthford`). The endor-infrastructure roots still hold the hosted zones and their records.
