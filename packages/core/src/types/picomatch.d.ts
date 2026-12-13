declare module "picomatch" {
  interface PicomatchOptions {
    dot?: boolean;
    nocase?: boolean;
    basename?: boolean;
    matchBase?: boolean;
  }
  interface PicomatchScanResult {
    input: string;
    prefix: string;
    /** The literal directory part before the first glob character ("" when the pattern starts with one). */
    base: string;
    glob: string;
    isGlob: boolean;
    negated: boolean;
  }
  function picomatch(
    glob: string | string[],
    options?: PicomatchOptions,
  ): (input: string) => boolean;
  namespace picomatch {
    function scan(input: string, options?: PicomatchOptions): PicomatchScanResult;
    function isMatch(
      input: string | string[],
      glob: string | string[],
      options?: PicomatchOptions,
    ): boolean;
  }

  export default picomatch;
}
