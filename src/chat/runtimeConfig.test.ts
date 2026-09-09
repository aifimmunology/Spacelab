import { describe, expect, it } from 'vitest';

import { parseAssistantRuntimeConfig } from './runtimeConfig';

describe('parseAssistantRuntimeConfig', () => {
  it('fails closed unless a supported version explicitly enables the assistant', () => {
    expect(parseAssistantRuntimeConfig(null)).toEqual({ enabled: false, apiBaseUrl: '' });
    expect(parseAssistantRuntimeConfig({ schemaVersion: 1, enabled: false })).toEqual({
      enabled: false,
      apiBaseUrl: '',
    });
    expect(parseAssistantRuntimeConfig({ schemaVersion: 2, enabled: true })).toEqual({
      enabled: false,
      apiBaseUrl: '',
    });
  });

  it('accepts only same-origin API routes and never browser-to-service credentials', () => {
    expect(
      parseAssistantRuntimeConfig({ schemaVersion: 1, enabled: true, apiBaseUrl: '' }),
    ).toEqual({ enabled: true, apiBaseUrl: '' });
    expect(
      parseAssistantRuntimeConfig({
        schemaVersion: 1,
        enabled: true,
        apiBaseUrl: '/assistant-api/',
      }),
    ).toEqual({ enabled: true, apiBaseUrl: '/assistant-api' });
    expect(
      parseAssistantRuntimeConfig({
        schemaVersion: 1,
        enabled: true,
        apiBaseUrl: 'https://assistant.example.org',
      }),
    ).toEqual({ enabled: false, apiBaseUrl: '' });
    for (const apiBaseUrl of [
      '/\\evil.example',
      '/assistant-api?redirect=https://evil.example',
      '/assistant-api#fragment',
      '//evil.example',
    ]) {
      expect(parseAssistantRuntimeConfig({ schemaVersion: 1, enabled: true, apiBaseUrl })).toEqual({
        enabled: false,
        apiBaseUrl: '',
      });
    }
  });
});
