import { describe, expect, it } from 'vitest'

import { defaultSyncName, publicNames } from '../src'

describe('defaultSyncName', () => {
  it('keeps a file-safe user, and escapes every other byte so no two users share a name', () => {
    expect(defaultSyncName('Ann.B-9')).toBe('sync-Ann.B-9')
    expect(defaultSyncName('a:b/c_d')).toBe('sync-a_3ab_2fc_5fd')
    expect(defaultSyncName('ü')).toBe('sync-_c3_bc')
    expect(defaultSyncName('a\nb')).toBe('sync-a_0ab')
    expect(defaultSyncName('a_3a')).not.toBe(defaultSyncName('a:'))
  })
})

describe('publicNames', () => {
  it('lists each surface given, with its defaults', () => {
    expect(publicNames({ sync: { user: 'u1' }, djangoFetch: {}, codegen: {} })).toEqual([
      { name: 'sync.name', value: 'sync-u1', default: 'sync-u1', isDefault: true },
      { name: 'sync.protocolHeader', value: 'Sync-Protocol', default: 'Sync-Protocol', isDefault: true },
      { name: 'sync.syncPath', value: '/sync', default: '/sync', isDefault: true },
      { name: 'djangoFetch.csrfCookieName', value: 'csrftoken', default: 'csrftoken', isDefault: true },
      { name: 'djangoFetch.csrfHeaderName', value: 'X-CSRFToken', default: 'X-CSRFToken', isDefault: true },
      { name: 'djangoFetch.correlationHeader', value: 'X-Request-Id', default: 'X-Request-Id', isDefault: true },
      { name: 'codegen.correlationHeader', value: 'X-Request-Id', default: 'X-Request-Id', isDefault: true },
    ])
  })

  it('tells a name the project set from the default', () => {
    const names = publicNames({
      sync: { user: 'u1', name: 'acme', protocolHeader: 'Acme-Sync', syncPath: '/v0/sync' },
      djangoFetch: { csrfCookieName: 'acme_csrf', csrfHeaderName: 'X-Acme-CSRF', correlationHeader: 'X-Trace' },
      codegen: { correlationHeader: 'X-Trace' },
    })
    expect(names.map(({ name, value, isDefault }) => [name, value, isDefault])).toEqual([
      ['sync.name', 'acme', false],
      ['sync.protocolHeader', 'Acme-Sync', false],
      ['sync.syncPath', '/v0/sync', false],
      ['djangoFetch.csrfCookieName', 'acme_csrf', false],
      ['djangoFetch.csrfHeaderName', 'X-Acme-CSRF', false],
      ['djangoFetch.correlationHeader', 'X-Trace', false],
      ['codegen.correlationHeader', 'X-Trace', false],
    ])
  })

  it('lists nothing for a surface not given', () => {
    expect(publicNames({})).toEqual([])
  })
})
