/** Bloqueo de login: máx. `max` fallos por usuario+IP dentro de `windowMs`. */
export class LoginLimiter {
  private fails = new Map<string, number[]>();
  constructor(private readonly max = 5, private readonly windowMs = 15 * 60_000, private readonly nowMs: () => number = Date.now) {}

  private recent(key: string): number[] {
    const cutoff = this.nowMs() - this.windowMs;
    const list = (this.fails.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length) this.fails.set(key, list);
    else this.fails.delete(key);
    return list;
  }
  private key(username: string, ip: string): string {
    return `${username.toLowerCase()}|${ip}`;
  }
  /** Segundos de espera restantes (0 = permitido). */
  retryAfter(username: string, ip: string): number {
    const list = this.recent(this.key(username, ip));
    if (list.length < this.max) return 0;
    const first = list[0] ?? this.nowMs();
    return Math.max(1, Math.ceil((first + this.windowMs - this.nowMs()) / 1000));
  }
  recordFailure(username: string, ip: string): void {
    const k = this.key(username, ip);
    this.fails.set(k, [...this.recent(k), this.nowMs()]);
  }
  reset(username: string, ip: string): void {
    this.fails.delete(this.key(username, ip));
  }
}
