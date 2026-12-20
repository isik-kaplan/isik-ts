import { main } from './cli'
import { systemContext } from './context'

// Neither promise rejects: main answers an exit code for every failure, and cleanUp logs each one.
const context = systemContext()
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    context.cleanUp().finally(() => process.exit(130))
  })
}
main(process.argv.slice(2), context).then((code) => (process.exitCode = code))
