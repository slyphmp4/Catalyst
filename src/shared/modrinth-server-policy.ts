/** Only explicitly server-compatible projects are eligible in a server manager. */
export function supportsServer(side: unknown): boolean {
  return side === "required" || side === "optional";
}

export function serverEnvironmentLabel(clientSide: unknown, serverSide: unknown): string {
  if (supportsServer(serverSide)) {
    if (supportsServer(clientSide)) return "Client & Server";
    return clientSide === "unsupported" ? "Server" : "Server (client unknown)";
  }
  return serverSide === "unsupported" && supportsServer(clientSide) ? "Client only" : "Server support unverified";
}
