/**
 * Same-origin browser → server event tunnel.
 * One owner for the path so proxy, CSP, and the vendor adapter stay aligned.
 */
export const OBSERVABILITY_TUNNEL_PATH = "/monitoring";

/** Trailing-slash 308 would drop a tunnel POST body — proxy must skip these. */
export function isObservabilityTunnelPath(pathname: string) {
  return (
    pathname === OBSERVABILITY_TUNNEL_PATH
    || pathname.startsWith(`${OBSERVABILITY_TUNNEL_PATH}/`)
  );
}
