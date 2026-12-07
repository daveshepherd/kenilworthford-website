export const STAGES = ['local', 'development', 'production'] as const;
export type Stage = (typeof STAGES)[number];

/**
 * Reads the deployment stage from the STAGE environment variable.
 *
 * Local synths and CI builds don't set it and get 'local'. The release
 * workflow's deploy jobs set it to 'development' or 'production'. An
 * unrecognised value fails the synth so resources are never mis-tagged.
 */
export function resolveStage(env: NodeJS.ProcessEnv = process.env): Stage {
  const stage = env.STAGE?.trim();
  if (!stage) {
    return 'local';
  }
  if (!(STAGES as readonly string[]).includes(stage)) {
    throw new Error(
      `Unknown STAGE "${stage}". Expected one of: ${STAGES.join(', ')}`,
    );
  }
  return stage as Stage;
}

const API_ENDPOINTS: Record<Stage, string> = {
  local: 'https://api.dev.kenilworthford.com',
  development: 'https://api.dev.kenilworthford.com',
  production: 'https://api.kenilworthford.com',
};

/**
 * The river-levels API the site reads the ford's status and chart from. It's
 * written to each release's config.js, so one build can be deployed to every
 * stage.
 */
export function apiEndpoint(stage: Stage): string {
  return API_ENDPOINTS[stage];
}

const VAPID_PUBLIC_KEYS: Record<Stage, string> = {
  local: 'BJbD4GmGqDGMkJtI_lK6eA03GlpXT4VMm9Ya3Iyvja9zotVBdwD91MtftgXZmOkngORjxryg3j8KGcpRV3h8kSs',
  development: 'BJbD4GmGqDGMkJtI_lK6eA03GlpXT4VMm9Ya3Iyvja9zotVBdwD91MtftgXZmOkngORjxryg3j8KGcpRV3h8kSs',
  production: 'BKHBMvHWMaJc461elIySJYcMbebtvNfy7uF07byeyMyvp_TvX52EL_kHyKODxFv7SNMDA49Uv9joxdxnfux6N8Y',
};

/**
 * The public half of the stage's VAPID key pair, which browsers subscribe to
 * web push with. river-levels keeps the pair in the /river-levels/vapid-keys
 * SSM parameter and signs each notification with it. It isn't secret. It's
 * written to config.js, like the API endpoint.
 */
export function vapidPublicKey(stage: Stage): string {
  return VAPID_PUBLIC_KEYS[stage];
}

const PUSH_NOTIFICATIONS: Record<Stage, boolean> = {
  local: true,
  development: true,
  // Off until web push has been tried out on development
  production: false,
};

/**
 * Whether the stage's site offers web push notifications. Off, config.js has
 * no VAPID public key, so the "Notify me" control stays hidden.
 */
export function pushNotificationsEnabled(stage: Stage): boolean {
  return PUSH_NOTIFICATIONS[stage];
}

/** The VAPID public key for the stage's config.js: none if notifications are off. */
export function configVapidPublicKey(stage: Stage): string | undefined {
  return pushNotificationsEnabled(stage) ? vapidPublicKey(stage) : undefined;
}

export interface SiteDomain {
  /** The domain, such as dev.kenilworthford.com. */
  name: string;
  /**
   * Set while the domain is still on another CloudFront distribution. The
   * distribution gets the certificate but not the domain, so that
   * `aws cloudfront update-domain-association` can move the domain to it without a gap.
   * Remove it once the domain has moved.
   */
  pendingMove?: boolean;
}

const SITE_DOMAINS: Record<Stage, SiteDomain | undefined> = {
  local: undefined,
  development: { name: 'dev.kenilworthford.com' },
  production: { name: 'kenilworthford.com' },
};

/**
 * The domain the stage's distribution serves, if any. The hosted zones are in
 * endor-infrastructure, which holds the certificate's validation record and
 * points the domain at the distribution. A stage without one is only on its
 * CloudFront domain.
 */
export function siteDomain(stage: Stage): SiteDomain | undefined {
  return SITE_DOMAINS[stage];
}
