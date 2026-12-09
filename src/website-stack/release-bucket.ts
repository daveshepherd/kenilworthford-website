import { join } from 'path';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import {
  BucketDeployment,
  CacheControl,
  ISource,
  Source,
} from 'aws-cdk-lib/aws-s3-deployment';

/** What config.js gives the pages. */
export interface RuntimeConfiguration {
  /** The river-levels API, for the ford's status and chart, and web push subscriptions. */
  apiEndpoint: string;
  /**
   * The stage's VAPID public key, which browsers subscribe to web push with.
   * Left out where the stage doesn't offer notifications.
   */
  vapidPublicKey?: string;
}

/**
 * The release's config.js, which the pages load before their scripts. It's
 * written at deploy time, so the same build can be deployed to every stage.
 */
export function configScript(config: RuntimeConfiguration): string {
  const { apiEndpoint, vapidPublicKey } = config;
  return `window.__runtime_configuration = ${JSON.stringify({ apiEndpoint, vapidPublicKey }, null, 2)};\n`;
}

/** How long browsers and CloudFront cache each kind of file. */
export const CACHE_CONTROL = {
  // Hashed file names, so a file's content never changes
  assets: [
    CacheControl.setPublic(),
    CacheControl.maxAge(Duration.days(365)),
    CacheControl.fromString('immutable'),
  ],
  // Must be fetched every time, so a new release's service worker and
  // manifest are picked up straight away
  noCache: [CacheControl.noCache()],
  pages: [CacheControl.setPublic(), CacheControl.maxAge(Duration.minutes(5))],
};

export interface ReleaseBucketProps {
  /** The release to upload, such as 2.1.0. */
  version: string;
  /** The site build output, which holds a folder per version (dist/site). */
  siteDirectory: string;
  /** What the release's config.js points the site at. */
  config: RuntimeConfiguration;
}

export interface ReleaseBucket {
  bucket: Bucket;
  /** The uploads, which the version router waits for before it switches. */
  deployments: BucketDeployment[];
}

/**
 * Adds a private bucket holding a folder per release to the stack, and
 * uploads this release to `<version>/`. The website stack and the failover
 * stack each have one, so both regions hold the same files.
 *
 * The resources are added straight to the stack, not under a construct of
 * their own, so the website stack's bucket keeps its logical ID. A new one
 * would replace the bucket, and lose the earlier releases.
 */
export function addReleaseBucket(stack: Stack, props: ReleaseBucketProps): ReleaseBucket {
  const { version } = props;

  const bucket = new Bucket(stack, 'site-bucket', {
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    encryption: BucketEncryption.S3_MANAGED,
    enforceSSL: true,
    // Holds every release, which rollbacks and previews depend on
    removalPolicy: RemovalPolicy.RETAIN,
  });

  const releaseDirectory = join(props.siteDirectory, version);
  const release = Source.asset(releaseDirectory);
  const config = Source.data('config.js', configScript(props.config));

  // s3 sync sets one Cache-Control (and Content-Type) per deployment, so
  // there's a deployment for each kind of file. They never prune, and keep
  // their files if replaced, so earlier releases stay in the bucket.
  const deploy = (
    deploymentId: string,
    options: {
      sources: ISource[];
      cacheControl: CacheControl[];
      include?: string[];
      exclude?: string[];
      contentType?: string;
    },
  ) =>
    new BucketDeployment(stack, deploymentId, {
      ...options,
      destinationBucket: bucket,
      destinationKeyPrefix: `${version}/`,
      prune: false,
      retainOnDelete: true,
    });
  const deployments = [
    deploy('deploy-assets', {
      sources: [release],
      cacheControl: CACHE_CONTROL.assets,
      exclude: ['*'],
      include: ['assets/*'],
    }),
    deploy('deploy-service-worker', {
      sources: [release],
      cacheControl: CACHE_CONTROL.noCache,
      exclude: ['*'],
      include: ['sw.js'],
    }),
    deploy('deploy-manifest', {
      sources: [release],
      cacheControl: CACHE_CONTROL.noCache,
      contentType: 'application/manifest+json',
      exclude: ['*'],
      include: ['manifest.webmanifest'],
    }),
    deploy('deploy-pages', {
      sources: [release, config],
      cacheControl: CACHE_CONTROL.pages,
      exclude: ['assets/*', 'sw.js', 'manifest.webmanifest'],
    }),
  ];

  return { bucket, deployments };
}
