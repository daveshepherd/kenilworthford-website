import {
  apiEndpoint,
  configVapidPublicKey,
  pushNotificationsEnabled,
  resolveStage,
  siteDomain,
  vapidPublicKey,
} from '../src/stage';

describe('resolveStage', () => {
  test('that an unset or blank STAGE is local', () => {
    expect(resolveStage({})).toBe('local');
    expect(resolveStage({ STAGE: ' ' })).toBe('local');
  });

  test.each(['development', 'production'])('that STAGE=%s is accepted', (stage) => {
    expect(resolveStage({ STAGE: stage })).toBe(stage);
  });

  test('that an unknown STAGE fails', () => {
    expect(() => resolveStage({ STAGE: 'prod' })).toThrow('Unknown STAGE "prod"');
  });
});

describe('apiEndpoint', () => {
  test('that production uses the production API', () => {
    expect(apiEndpoint('production')).toBe('https://api.kenilworthford.com');
  });

  test.each(['local', 'development'] as const)('that %s uses the development API', (stage) => {
    expect(apiEndpoint(stage)).toBe('https://api.dev.kenilworthford.com');
  });
});

describe('pushNotificationsEnabled', () => {
  test.each([
    ['local', true],
    ['development', true],
    ['production', true],
  ] as const)('that %s offers notifications: %s', (stage, enabled) => {
    expect(pushNotificationsEnabled(stage)).toBe(enabled);
  });

  test('that config.js gets each stage\'s key where notifications are on', () => {
    for (const stage of ['local', 'development', 'production'] as const) {
      expect(configVapidPublicKey(stage)).toBe(vapidPublicKey(stage));
    }
  });
});

describe('vapidPublicKey', () => {
  test.each([
    ['local', 'BJbD4GmGqDGMkJtI_lK6eA03GlpXT4VMm9Ya3Iyvja9zotVBdwD91MtftgXZmOkngORjxryg3j8KGcpRV3h8kSs'],
    ['development', 'BJbD4GmGqDGMkJtI_lK6eA03GlpXT4VMm9Ya3Iyvja9zotVBdwD91MtftgXZmOkngORjxryg3j8KGcpRV3h8kSs'],
    ['production', 'BKHBMvHWMaJc461elIySJYcMbebtvNfy7uF07byeyMyvp_TvX52EL_kHyKODxFv7SNMDA49Uv9joxdxnfux6N8Y'],
  ] as const)('that %s subscribes with its stage\'s key', (stage, key) => {
    expect(vapidPublicKey(stage)).toBe(key);
  });

  test('that each is an uncompressed P-256 public key', () => {
    for (const stage of ['local', 'development', 'production'] as const) {
      const key = Buffer.from(vapidPublicKey(stage), 'base64url');
      expect(key).toHaveLength(65);
      expect(key[0]).toBe(4);
    }
  });
});

describe('siteDomain', () => {
  test('that development is served at dev.kenilworthford.com', () => {
    expect(siteDomain('development')).toEqual({ name: 'dev.kenilworthford.com' });
  });

  test('that production is served at kenilworthford.com', () => {
    expect(siteDomain('production')).toEqual({ name: 'kenilworthford.com' });
  });

  test('that local has no domain', () => {
    expect(siteDomain('local')).toBeUndefined();
  });
});
