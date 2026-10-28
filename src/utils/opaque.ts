// Wraps a large typed array so React's dev-mode prop diff doesn't walk it. In dev,
// React diffs every changed prop to build performance-timeline entries and iterates an
// array's elements, so a ~1M-point Uint8Array prop costs seconds per render.
// `value` is non-enumerable, which hides it from that walk.
export interface Opaque<T> {
  readonly value: T;
}

export const opaque = <T>(value: T): Opaque<T> =>
  Object.defineProperty({} as Opaque<T>, 'value', { value, enumerable: false });
