// Type declarations for zarr module (workaround for bundler moduleResolution)
declare module 'zarr' {
  export interface Store<T = any> {
    getItem(key: string): Promise<T>;
    setItem(key: string, value: T): Promise<void>;
    deleteItem(key: string): Promise<boolean>;
    containsItem(key: string): Promise<boolean>;
    keys(): Promise<string[]>;
  }

  export type TypedArray =
    | Int8Array
    | Uint8Array
    | Uint8ClampedArray
    | Int16Array
    | Uint16Array
    | Int32Array
    | Uint32Array
    | Float32Array
    | Float64Array;

  export class NestedArray<T extends TypedArray = TypedArray> {
    data: T;
    shape: number[];
    dtype: string;
    strides: number[];
    get(selection: any): NestedArray<T> | number;
    set(selection: any, value: any): void;
    flatten(): T;
  }

  export interface ZarrArrayMetadata {
    shape: number[];
    chunks: number[];
    dtype: string;
    compressor: any;
    fill_value: any;
    order: 'C' | 'F';
    filters: any[];
  }

  export interface Attributes<T = any> {
    asObject(): Promise<T>;
    getItem(key: string): Promise<any>;
    setItem(key: string, value: any): Promise<void>;
  }

  export class ZarrArray<StoreGetOptions = any> {
    store: Store<StoreGetOptions>;
    path: string;
    shape: number[];
    chunks: number[];
    dtype: string;
    attrs: Attributes;
    get(selection?: any): Promise<NestedArray<any>>;
    getRaw(selection?: any): Promise<any>;
    getRawChunk(chunkCoords: number[]): Promise<any>;
  }

  export class Group<StoreGetOptions = any> {
    store: Store<StoreGetOptions>;
    path: string;
    attrs: Attributes;
    getItem(key: string): Promise<Group<StoreGetOptions> | ZarrArray<StoreGetOptions>>;
    containsItem(key: string): Promise<boolean>;
    keys(): Promise<string[]>;
  }

  export interface OpenArrayOptions {
    shape?: number[];
    mode?: string;
    chunks?: number[] | boolean;
    dtype?: string;
    compressor?: any;
    fillValue?: any;
    order?: 'C' | 'F';
    store?: Store | string;
    overwrite?: boolean;
    path?: string;
    chunkStore?: Store;
    filters?: any[];
    cacheMetadata?: boolean;
    cacheAttrs?: boolean;
    dimensionSeparator?: string;
  }

  export function openArray(options?: OpenArrayOptions): Promise<ZarrArray<any>>;

  export function openGroup<StoreGetOptions = any>(
    store?: Store<StoreGetOptions> | string,
    path?: string | null,
    mode?: string,
    chunkStore?: Store<StoreGetOptions>,
    cacheAttrs?: boolean,
  ): Promise<Group<StoreGetOptions>>;

  export class HTTPStore implements Store<ArrayBuffer> {
    constructor(url: string, options?: { fetchOptions?: RequestInit; supportedMethods?: string[] });
    getItem(key: string): Promise<ArrayBuffer>;
    setItem(key: string, value: ArrayBuffer): Promise<void>;
    deleteItem(key: string): Promise<boolean>;
    containsItem(key: string): Promise<boolean>;
    keys(): Promise<string[]>;
  }

  export function slice(start?: number | null, stop?: number | null, step?: number | null): any;
}
