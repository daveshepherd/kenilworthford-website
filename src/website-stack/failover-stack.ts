import { Aws, CfnOutput, Stack, StackProps } from 'aws-cdk-lib';
import { PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { addReleaseBucket, RuntimeConfiguration } from './release-bucket';

export interface FailoverStackProps extends StackProps {
  /** The release to upload, such as 2.1.0. */
  version: string;
  /** The site build output, which holds a folder per version (dist/site). */
  siteDirectory: string;
  /** What the release's config.js points the site at. */
  config: RuntimeConfiguration;
}

/**
 * A copy of the website's bucket in a second region, which the distribution
 * falls back to when the main bucket fails. Each deploy uploads the release
 * here before the website stack switches to it.
 */
export class FailoverStack extends Stack {
  public readonly bucket: Bucket;

  constructor(scope: Construct, id: string, props: FailoverStackProps) {
    super(scope, id, props);

    const { bucket } = addReleaseBucket(this, props);
    this.bucket = bucket;

    // The distribution is in the website stack, which reads this bucket, so
    // naming the distribution here would be a circular reference. Any
    // distribution in the account can read the bucket instead. The site's
    // files are public anyway.
    bucket.addToResourcePolicy(new PolicyStatement({
      actions: ['s3:GetObject'],
      principals: [new ServicePrincipal('cloudfront.amazonaws.com')],
      resources: [bucket.arnForObjects('*')],
      conditions: {
        ArnLike: {
          'AWS:SourceArn': `arn:${Aws.PARTITION}:cloudfront::${Aws.ACCOUNT_ID}:distribution/*`,
        },
      },
    }));

    new CfnOutput(this, 'BucketName', { value: bucket.bucketName });
  }
}
