import { Annotations, CfnOutput, Stack, StackProps } from 'aws-cdk-lib';
import { ICertificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HttpVersion,
  PriceClass,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { OriginGroup, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { Bucket, IBucket } from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { addReleaseBucket } from './release-bucket';
import { versionRouterCode } from './version-router';

export { CACHE_CONTROL, configScript } from './release-bucket';
export type { RuntimeConfiguration } from './release-bucket';

/**
 * The status codes from the main bucket that send a request to the failover
 * bucket. CloudFront also falls back when it can't connect, or times out. A
 * missing file is a 403 from S3, as the distribution can't list the bucket,
 * so a lost file or a broken bucket policy falls back too.
 */
export const FALLBACK_STATUS_CODES = [403, 404, 500, 502, 503, 504];

export interface WebsiteStackProps extends StackProps {
  /** The release to upload and make active, such as 2.1.0. */
  version: string;
  /** The site build output, which holds a folder per version (dist/site). */
  siteDirectory: string;
  /** The river-levels API the release's config.js points the site at. */
  apiEndpoint: string;
  /**
   * The stage's VAPID public key, for web push subscriptions, also in
   * config.js. Without one, the site doesn't offer notifications.
   */
  vapidPublicKey?: string;
  /**
   * The domain the distribution serves, and its certificate (in us-east-1).
   * Without one, the site is only on its CloudFront domain.
   */
  domain?: {
    name: string;
    certificate: ICertificate;
    /**
     * The domain is still on another distribution, so this one only gets the
     * certificate, ready for `aws cloudfront update-domain-association` to move the
     * domain here.
     */
    pendingMove?: boolean;
  };
  /**
   * The failover stack's bucket, in another region, which the distribution
   * falls back to when the main bucket fails. Without one, it only has the
   * main bucket.
   */
  failoverBucket?: IBucket;
}

/**
 * The website: a private bucket holding a folder per release, and a
 * CloudFront distribution whose version router serves the active release.
 *
 * Each deploy uploads its release's folder alongside the earlier ones, then
 * points the router at it. Earlier releases stay in the bucket, so they can be
 * previewed with ?version=x.y.z, and rolled back to by redeploying them.
 *
 * With a failover bucket, the distribution falls back to it when the main
 * bucket fails. The app deploys the failover stack first, so the router only
 * switches once both regions have the release.
 */
export class WebsiteStack extends Stack {
  public readonly bucket: Bucket;
  public readonly distribution: Distribution;

  constructor(scope: Construct, id: string, props: WebsiteStackProps) {
    super(scope, id, props);
    const { version } = props;
    const servedDomain = props.domain && !props.domain.pendingMove ? props.domain.name : undefined;

    const { bucket, deployments } = addReleaseBucket(this, {
      version,
      siteDirectory: props.siteDirectory,
      config: { apiEndpoint: props.apiEndpoint, vapidPublicKey: props.vapidPublicKey },
    });
    this.bucket = bucket;

    const versionRouter = new Function(this, 'version-router', {
      code: FunctionCode.fromInline(versionRouterCode(version)),
      comment: `Serves release ${version} at the site root`,
      runtime: FunctionRuntime.JS_2_0,
    });
    // Only switch to the release once all of it is in the bucket
    for (const deployment of deployments) {
      versionRouter.node.addDependency(deployment);
    }

    this.distribution = new Distribution(this, 'distribution', {
      comment: 'kenilworthford.com website',
      certificate: props.domain?.certificate,
      domainNames: servedDomain ? [servedDomain] : undefined,
      defaultBehavior: {
        allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
        // Honours each file's Cache-Control
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        compress: true,
        functionAssociations: [
          {
            eventType: FunctionEventType.VIEWER_REQUEST,
            function: versionRouter,
          },
        ],
        origin: this.origin(props.failoverBucket),
        responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      httpVersion: HttpVersion.HTTP2_AND_3,
      // North America and Europe, which covers a UK site's visitors
      priceClass: PriceClass.PRICE_CLASS_100,
    });
    if (props.failoverBucket) {
      Annotations.of(this).acknowledgeWarning(
        '@aws-cdk/aws-cloudfront-origins:updateImportedBucketPolicyOac',
        'The failover stack gives the account\'s distributions read access to its bucket',
      );
    }
    if (props.domain?.pendingMove) {
      Annotations.of(this.distribution).acknowledgeWarning(
        '@aws-cdk/aws-cloudfront:emptyDomainNames',
        'The domain is moved here with update-domain-association, then added',
      );
    }

    new CfnOutput(this, 'DistributionDomainName', {
      value: this.distribution.distributionDomainName,
    });
    new CfnOutput(this, 'DistributionId', {
      value: this.distribution.distributionId,
    });
    new CfnOutput(this, 'BucketName', { value: this.bucket.bucketName });
    new CfnOutput(this, 'Version', { value: version });
    if (servedDomain) {
      new CfnOutput(this, 'SiteDomain', { value: servedDomain });
    }
  }

  /**
   * The main bucket, or, with a failover bucket, an origin group that falls
   * back to it.
   */
  private origin(failoverBucket?: IBucket) {
    const main = S3BucketOrigin.withOriginAccessControl(this.bucket);
    if (!failoverBucket) {
      return main;
    }
    // Imported, so the origin doesn't add the distribution to the bucket's
    // policy, which would make the failover stack depend on this one. The
    // failover stack's own policy lets the distribution read it.
    const failover = Bucket.fromBucketAttributes(this, 'failover-bucket', {
      bucketName: failoverBucket.bucketName,
      region: failoverBucket.env.region,
    });
    return new OriginGroup({
      primaryOrigin: main,
      fallbackOrigin: S3BucketOrigin.withOriginAccessControl(failover),
      fallbackStatusCodes: FALLBACK_STATUS_CODES,
    });
  }
}
