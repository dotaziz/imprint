// Typings for esbuild import-attribute loaders (the Angular replacement for Vite's ?inline / ?raw / ?url).
// import css from './x.css' with { loader: 'text' };   -> file contents as a string
// import url from 'pkg/file.wasm' with { loader: 'file' }; -> URL of the emitted, hashed file
declare module '*.css' {
  const content: string;
  export default content;
}
declare module '*.wasm' {
  const url: string;
  export default url;
}
declare module '*.zip' {
  const url: string;
  export default url;
}
