/** A task can call `hold` to keep the next task waiting after its own result is out. */
export type Task<T> = (hold: (until: Promise<unknown>) => void) => Promise<T>

/** Runs tasks one after the other. A rejected task does not stop the next one. */
export function createQueue(): <T>(task: Task<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return (task) => {
    let held: Promise<unknown> = Promise.resolve()
    const run = tail.then(() => task((until) => { held = until }))
    tail = run.catch(() => undefined).then(() => held).catch(() => undefined)
    return run
  }
}
