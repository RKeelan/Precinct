/** The parts of the Khronos glTF validator's API that the tests use. */
declare module "gltf-validator" {
  interface Message {
    code: string;
    message: string;
    severity: number;
    pointer?: string;
  }

  interface Report {
    issues: {
      numErrors: number;
      numWarnings: number;
      numInfos: number;
      numHints: number;
      messages: Message[];
    };
  }

  export function validateBytes(
    data: Uint8Array,
    options?: { format?: "glb" | "gltf"; maxIssues?: number },
  ): Promise<Report>;
}
