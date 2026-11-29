// Golden vectors shared by the backend's canonical JSON tests and packages/sdk.
// The values must stay identical to the frontend and reexecutor-agent suites,
// as CONTRIBUTING.md requires.

export const GOLDEN_VECTORS: Array<{ name: string; input: unknown; expected: string }> = [
  { name: "undefined", input: undefined, expected: "null" },
  { name: "null", input: null, expected: "null" },
  { name: "NaN", input: Number.NaN, expected: "null" },
  { name: "Infinity", input: Number.POSITIVE_INFINITY, expected: "null" },
  { name: "-0", input: -0, expected: "0" },
  {
    name: "nested object with arrays and undefined values",
    input: { b: 1, a: { d: 2, c: [3, { z: 1, y: undefined, x: null }] } },
    expected: '{"a":{"c":[3,{"x":null,"z":1}],"d":2},"b":1}',
  },
  {
    name: "UTF-16 key sorting order with numbers and case",
    input: { b: 1, a: 3, B: 2, "10": 1, "9": 2 },
    expected: '{"10":1,"9":2,"B":2,"a":3,"b":1}',
  },
  {
    name: "array with undefined and null",
    input: [undefined, 1, null],
    expected: "[null,1,null]",
  },
  {
    name: "string with newline and escaped quotes",
    input: 'é \n"x"',
    expected: '"é \\n\\"x\\""',
  },
  { name: "empty object", input: {}, expected: "{}" },
  { name: "empty array", input: [], expected: "[]" },
  { name: "object with only undefined value", input: { a: undefined }, expected: "{}" },
  {
    name: "keys with non-ascii characters (UTF-16 order)",
    input: { "é": 1, z: 2, a: 3 },
    expected: '{"a":3,"z":2,"é":1}',
  },
];

export const GOLDEN_HASHES: Array<{ input: unknown; sha256: string }> = [
  {
    input: { b: 1, a: { d: 2, c: [3, { z: 1, y: undefined, x: null }] } },
    sha256: "c17610e9170edec56ed86af4e6e110091e79f42f7bc4460eb101ab613aeab138",
  },
  {
    input: { b: 1, a: 3, B: 2, "10": 1, "9": 2 },
    sha256: "99158e82efe4e49f542f73bbf83b8c783fa8fe10c452d680ca7a2e3eeb465e37",
  },
];
