declare module "picomatch" {
  interface PicomatchOptions {
    dot?: boolean;
    nocase?: boolean;
    basename?: boolean;
    matchBase?: boolean;
  }
  function picomatch(
    glob: string | string[],
    options?: PicomatchOptions,
  ): (input: string) => boolean;

  export default picomatch;
}
