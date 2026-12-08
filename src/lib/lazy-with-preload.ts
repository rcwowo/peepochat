import * as React from "react"

export type PreloadableComponent<P extends object> = React.FC<P> & {
  preload: () => Promise<void>
}

export function createPreloader<T>(load: () => Promise<T>) {
  let pending: Promise<T> | null = null
  let loaded: { value: T } | null = null

  const loadOnce = () => {
    if (!pending) {
      pending = load().then(
        (value) => {
          loaded = { value }
          return value
        },
        (error: unknown) => {
          pending = null
          throw error
        }
      )
    }
    return pending
  }

  const preload = () =>
    loadOnce().then(
      () => undefined,
      () => undefined
    )

  const getLoaded = () => loaded

  return { loadOnce, preload, getLoaded }
}

export function lazyWithPreload<P extends object>(
  load: () => Promise<React.ComponentType<P>>
): PreloadableComponent<P> {
  const { loadOnce, preload, getLoaded } = createPreloader(load)
  const Lazy = React.lazy(async () => ({ default: await loadOnce() }))

  function Preloadable(props: P) {
    const Component = getLoaded()?.value ?? Lazy
    return React.createElement(Component as React.ComponentType<P>, props)
  }

  return Object.assign(Preloadable, { preload })
}

export function preloadIntentProps(preload: () => unknown) {
  const handle = () => {
    void preload()
  }
  return {
    onPointerEnter: handle,
    onFocus: handle,
  }
}
