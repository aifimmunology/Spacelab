/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly DATA_SERVER_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
