declare module "picomatch" {
  function picomatch(
    pattern: string | string[],
    options?: Record<string, unknown>,
  ): (input: string) => boolean;
  export default picomatch;
}
