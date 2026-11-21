export function add(a: number, b: number): number {
  // Intentional bug for agent testing: should be a + b
  return a - b;
}

export function multiply(a: number, b: number): number {
  return a * b;
}
