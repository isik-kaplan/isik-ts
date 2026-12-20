import type { Context } from './context'

/** Reads one secret by its item name, such as `asc-api-key`. Rejects when it is missing. */
export type Credentials = (item: string) => Promise<string>

/** Every item a release reads, by platform. */
export const CREDENTIAL_ITEMS = {
  ios: ['asc-api-key', 'ios-dist-key', 'ios-dist-cert'],
  android: ['play-service-account', 'android-upload-keystore', 'android-upload-password', 'android-upload-alias'],
} as const

/** The env prefix for a service: `dendera-release` reads `DENDERA_RELEASE_ASC_API_KEY`. */
export const envPrefix = (service: string) => service.toUpperCase().replace(/[^A-Z0-9]+/g, '_')

const envName = (prefix: string, item: string) => `${prefix}_${envPrefix(item)}`

/** Secrets from the macOS Keychain: the generic password whose service is `<service>.<item>`. */
export function keychainCredentials(context: Context, service: string): Credentials {
  return async (item) => {
    const name = `${service}.${item}`
    const { stdout } = await context
      .run('security', ['find-generic-password', '-s', name, '-w'], { capture: true })
      .catch(() => {
        throw new Error(`release: the Keychain has no item ${name}`)
      })
    const value = stdout.replace(/\n$/, '')
    context.secret(value)
    return value
  }
}

/** Secrets from the environment: `<PREFIX>_<ITEM>`, for a machine without a Keychain. */
export function envCredentials(context: Context, service: string): Credentials {
  const prefix = envPrefix(service)
  return async (item) => {
    const name = envName(prefix, item)
    const value = context.env[name]
    if (!value) throw new Error(`release: ${name} is not set`)
    context.secret(value)
    return value
  }
}

/** The environment a build sees: the caller's, without NODE_ENV (it drops dev dependencies) or any secret. */
export function buildEnv(env: NodeJS.ProcessEnv, service: string): NodeJS.ProcessEnv {
  const prefix = `${envPrefix(service)}_`
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => name !== 'NODE_ENV' && !name.startsWith(prefix))
  ) as NodeJS.ProcessEnv
}
