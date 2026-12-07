import * as React from "react"

export type PreloadableComponent<P extends object> = React.LazyExoticComponent<
  React.ComponentType<P>
> & {
  preload: () => Promise<void>
}

export function createPreloader<T>(load: () => Promise<T>) {
  let pending: Promise<T> | null = null

  const loadOnce = () => {
    if (!pending) {
      pending = load().catch((error: unknown) => {
        pending = null
        throw error
      })
    }
    return pending
  }

  const preload = () =>
    loadOnce().then(
      () => undefined,
      () => undefined
    )

  return { loadOnce, preload }
}

export function lazyWithPreload<P extends object>(
  load: () => Promise<React.ComponentType<P>>
): PreloadableComponent<P> {
  const { loadOnce, preload } = createPreloader(load)
  const Component = React.lazy(async () => ({ default: await loadOnce() }))
  return Object.assign(Component, { preload })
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
