/**
 * Future-proof extension point for exposing local QA/Preview dev servers
 * outside the local network (e.g. via `cloudflared` quick/named tunnels)
 * without modifying Orchestrator or QaEngineerAgent internals.
 */
export interface PreviewTunnelProvider {
  readonly name: string;
  openTunnel(localPort: number): Promise<string | null>;
  closeTunnel(localPort: number): Promise<void>;
  closeAll(): Promise<void>;
}

export class NoopPreviewTunnelProvider implements PreviewTunnelProvider {
  public readonly name = 'noop';

  public async openTunnel(_localPort: number): Promise<string | null> {
    return null;
  }

  public async closeTunnel(_localPort: number): Promise<void> {
    // Intentionally no-op until a tunnel provider (e.g. Cloudflare Tunnel) is plugged in.
  }

  public async closeAll(): Promise<void> {
    // Intentionally no-op.
  }
}
