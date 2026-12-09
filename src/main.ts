import { existsSync } from 'fs';
import { join } from 'path';
import { App, Tags } from 'aws-cdk-lib';
import { apiEndpoint, configVapidPublicKey, resolveStage, siteDomain } from './stage';
import { resolveVersion } from './version';
import { WebsiteStack } from './website-stack';
import { CertificateStack } from './website-stack/certificate-stack';
import { FailoverStack } from './website-stack/failover-stack';

const app = new App();
const stage = resolveStage();
const version = resolveVersion();

// Built by the site:build task, which the build runs before synthesizing
const siteDirectory = join('dist', 'site');
if (!existsSync(join(siteDirectory, version, 'index.html'))) {
  throw new Error(
    `No site build for version ${version} in ${siteDirectory}/${version}. Run "npx projen site:build" first.`,
  );
}

// CloudFront only uses certificates in us-east-1, so a stage with a domain
// has a certificate stack there, which the website stack reads across regions
const domain = siteDomain(stage);
const certificateStack = domain
  ? new CertificateStack(app, 'KenilworthfordWebsiteCertificate', {
    crossRegionReferences: true,
    domainName: domain.name,
    env: { region: 'us-east-1' },
  })
  : undefined;

// A copy of the site in a second region, which the distribution falls back to
const config = { apiEndpoint: apiEndpoint(stage), vapidPublicKey: configVapidPublicKey(stage) };
const failoverStack = new FailoverStack(app, 'KenilworthfordWebsiteFailover', {
  config,
  crossRegionReferences: true,
  env: { region: 'eu-west-1' },
  siteDirectory,
  version,
});

const websiteStack = new WebsiteStack(app, 'KenilworthfordWebsite', {
  apiEndpoint: config.apiEndpoint,
  crossRegionReferences: true,
  domain: domain && certificateStack
    ? { ...domain, certificate: certificateStack.certificate }
    : undefined,
  env: { region: 'eu-west-2' },
  failoverBucket: failoverStack.bucket,
  siteDirectory,
  vapidPublicKey: config.vapidPublicKey,
  version,
});
// The router only switches once the failover bucket has the release too
websiteStack.addStackDependency(failoverStack);

Tags.of(app).add('endor:ManagedBy', 'cdk');
Tags.of(app).add('endor:Stage', stage);
Tags.of(app).add('endor:Version', version);

app.synth();
