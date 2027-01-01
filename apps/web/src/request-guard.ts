/** Invalidates old room/session work and superseded requests in each channel. */
export class RequestGuard {
  private scope = '';
  private revision = 0;
  private channels = new Map<string, number>();
  setScope(scope: string) { if (this.scope !== scope) { this.scope = scope; this.revision++; this.channels.clear(); } }
  begin(channel: string) {
    const revision = this.revision;
    const request = (this.channels.get(channel) ?? 0) + 1;
    this.channels.set(channel, request);
    return () => this.revision === revision && this.channels.get(channel) === request;
  }
}
