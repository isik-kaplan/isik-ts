// @vitest-environment node
import { createPublicKey, generateKeyPairSync, verify } from 'crypto'
import { describe, expect, it, vi } from 'vitest'

import { cleanups, quoted, systemContext } from '../../src/release/context'
import { buildEnv, envCredentials, envPrefix, keychainCredentials } from '../../src/release/credentials'
import { signJwt } from '../../src/release/jwt'
import { ecKey, fake } from './support'

describe('cleanups', () => {
  it('runs the deferred steps last first, logs a failing one and goes on, and runs each once', async () => {
    const lines: string[] = []
    const order: string[] = []
    const { defer, cleanUp } = cleanups((line) => lines.push(line))
    defer(async () => order.push('first'))
    defer(async () => {
      throw new Error('boom')
    })
    defer(async () => order.push('last'))
    await cleanUp()
    await cleanUp()
    expect(order).toEqual(['last', 'first'])
    expect(lines).toEqual(['cleanup failed: Error: boom'])
  })

  it('masks every secret in a log line, and ignores an empty one', () => {
    const lines: string[] = []
    const { secret, log } = cleanups((line) => lines.push(line))
    secret('hunter2')
    secret('')
    secret('s3')
    log('pw hunter2 and hunter2, s3!')
    expect(lines).toEqual(['pw *** and ***, ***!'])
  })
})

describe('quoted', () => {
  it('leaves a plain argument and quotes the rest', () => {
    expect(quoted('-P@a%b+c=d:e,f./g-h_1')).toBe('-P@a%b+c=d:e,f./g-h_1')
    expect(quoted('a b')).toBe("'a b'")
    expect(quoted("it's")).toBe("'it'\\''s'")
    expect(quoted('')).toBe("''")
  })
})

describe('systemContext', () => {
  const node = process.execPath

  it('captures output, logs the command, and passes cwd and env', async () => {
    const context = systemContext()
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const script = 'process.stdout.write(process.cwd() + ":" + process.env.X); process.stderr.write("e")'
    const output = await context.run(node, ['-e', script], { capture: true, cwd: '/', env: { X: 'y' } })
    expect(output).toEqual({ stdout: '/:y', stderr: 'e' })
    expect(write).toHaveBeenCalledWith(`$ ${node} -e '${script}'\n`)
    write.mockRestore()
    expect(context.home).not.toBe('')
    expect(context.platform).toBe(process.platform)
    expect(context.env).toBe(process.env)
    expect(context.fetch).toBe(globalThis.fetch)
  })

  it('shows output when not capturing, and uses the process env by default', async () => {
    const context = systemContext()
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    process.env.ISIKK_RELEASE_PROBE = 'p'
    expect(await context.run(node, ['-e', 'process.exit(process.env.ISIKK_RELEASE_PROBE === "p" ? 0 : 3)'])).toEqual({
      stdout: '',
      stderr: '',
    })
    delete process.env.ISIKK_RELEASE_PROBE
    write.mockRestore()
  })

  it('rejects with the exit code and the captured stderr, or with a spawn error', async () => {
    const context = systemContext()
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await expect(
      context.run(node, ['-e', 'process.stderr.write(" bad \\n"); process.exit(4)'], { capture: true })
    ).rejects.toThrow(new Error(`${node} -e exited with 4:\nbad`))
    await expect(context.run(node, ['-e', 'process.exit(5)'], { capture: true })).rejects.toThrow(
      new Error(`${node} -e exited with 5`)
    )
    await expect(context.run(node, [], { capture: true, env: {}, cwd: '/' }).then(() => 'ran')).resolves.toBe('ran')
    await expect(context.run('/no/such/command', [])).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(context.run('false', [], { capture: true })).rejects.toThrow(new Error('false exited with 1'))
    write.mockRestore()
  })

  it('sleeps for the time asked', async () => {
    vi.useFakeTimers()
    const slept = vi.fn()
    const sleeping = systemContext().sleep(1000).then(slept)
    await vi.advanceTimersByTimeAsync(999)
    expect(slept).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(slept).toHaveBeenCalled()
    await sleeping
    vi.useRealTimers()
  })
})

describe('credentials', () => {
  it('names the env prefix after the service', () => {
    expect(envPrefix('dendera-release')).toBe('DENDERA_RELEASE')
    expect(envPrefix('a.b--c')).toBe('A_B_C')
  })

  it('reads a Keychain item without its last newline, and masks it', async () => {
    const { context, on, calls, lines } = fake()
    on('security find-generic-password', () => ({ stdout: 'line one\nsecret\n\n' }))
    expect(await keychainCredentials(context, 'acme-release')('ios-dist-key')).toBe('line one\nsecret\n')
    expect(calls[0]).toEqual({
      command: 'security',
      args: ['find-generic-password', '-s', 'acme-release.ios-dist-key', '-w'],
      options: { capture: true },
    })
    context.log('secret')
    expect(lines).toEqual(['secret'])
    context.log('line one\nsecret\n')
    expect(lines[1]).toBe('***')
  })

  it('names a missing Keychain item', async () => {
    const { context, on } = fake()
    on('security', () => {
      throw new Error('44')
    })
    await expect(keychainCredentials(context, 's')('asc-api-key')).rejects.toThrow(
      new Error('release: the Keychain has no item s.asc-api-key')
    )
  })

  it('reads an env item, masks it, and names a missing or empty one', async () => {
    const { context, lines } = fake({ env: { ACME_RELEASE_ASC_API_KEY: '{"k":1}', ACME_RELEASE_IOS_DIST_KEY: '' } })
    const read = envCredentials(context, 'acme-release')
    expect(await read('asc-api-key')).toBe('{"k":1}')
    context.log('{"k":1}')
    expect(lines).toEqual(['***'])
    await expect(read('ios-dist-key')).rejects.toThrow(new Error('release: ACME_RELEASE_IOS_DIST_KEY is not set'))
    await expect(read('play-service-account')).rejects.toThrow('ACME_RELEASE_PLAY_SERVICE_ACCOUNT is not set')
  })

  it('keeps NODE_ENV and every secret out of the build env', () => {
    expect(
      buildEnv(
        { PATH: '/bin', NODE_ENV: 'production', ACME_RELEASE_X: 's', ACME_RELEASEX: 'k', EXPO_PUBLIC_A: 'a' },
        'acme-release'
      )
    ).toEqual({ PATH: '/bin', ACME_RELEASEX: 'k', EXPO_PUBLIC_A: 'a' })
  })
})

describe('signJwt', () => {
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>

  it('signs ES256 in the JOSE (r||s) encoding', () => {
    const key = ecKey()
    const token = signJwt('ES256', { kid: 'K1' }, { iss: 'i' }, key)
    const [header, payload, signature] = token.split('.')
    expect(decode(header)).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'K1' })
    expect(decode(payload)).toEqual({ iss: 'i' })
    const raw = Buffer.from(signature, 'base64url')
    expect(raw).toHaveLength(64)
    expect(
      verify(
        'sha256',
        Buffer.from(`${header}.${payload}`),
        { key: createPublicKey(key), dsaEncoding: 'ieee-p1363' },
        raw
      )
    ).toBe(true)
  })

  it('signs RS256', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const [header, payload, signature] = signJwt('RS256', {}, { a: 1 }, pem).split('.')
    expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(verify('sha256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(
      true
    )
  })
})

describe('the entry point', () => {
  it('exports the command and every step', async () => {
    const release = await import('../../src/release')
    for (const name of [
      'main',
      'USAGE',
      'systemContext',
      'cleanups',
      'releaseIos',
      'releaseAndroid',
      'loadReleaseConfig',
      'appIdentity',
      'keychainCredentials',
      'envCredentials',
      'patchSigning',
      'checkPermissions',
      'playApi',
      'asc',
      'signJwt',
      'scratchCopy',
    ]) {
      expect(release, name).toHaveProperty(name)
    }
  })
})
