// The bundler turns an imported image into its URL, which UI Kit's Image takes as its src.
declare module '*.svg' {
  const src: string;
  export default src;
}
