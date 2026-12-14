/**
 * Production-grade vs test/mock provider classification.
 *
 * Mock/test providers are useful for offline development and unit tests, but
 * their output must never satisfy a production capability requirement without
 * an explicit opt-in (and then it is recorded as an allowed test-provider use).
 */

const TEST_PROVIDER_IDS = new Set(["mock", "test", "fake", "dummy", "local-test"]);
const TEST_CONNECTION_IDS = new Set(["mock", "test", "fake"]);
const TEST_ENTRY_PREFIXES = ["model:mock:", "model:test:", "model:fake:", "connection:mock:"];

function clean(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/** True when a provider id / connection id / entry id / model name denotes a test provider. */
export function isTestProviderValue(value: string | null | undefined): boolean {
  const v = clean(value);
  if (!v) return false;
  if (TEST_PROVIDER_IDS.has(v) || TEST_CONNECTION_IDS.has(v)) return true;
  if (v.startsWith("mock-") || v.startsWith("mock_")) return true;
  if (TEST_ENTRY_PREFIXES.some((prefix) => v.startsWith(prefix))) return true;
  // Model names like "mock-v1", "mock-director-1", "mock-image-1".
  if (/^mock(?:[-_.]|$)/.test(v)) return true;
  return false;
}

export interface ProviderReference {
  provider?: string | null;
  model?: string | null;
  entryId?: string | null;
  connectionId?: string | null;
}

export function isTestProviderReference(reference: ProviderReference): boolean {
  return (
    isTestProviderValue(reference.provider) ||
    isTestProviderValue(reference.model) ||
    isTestProviderValue(reference.entryId) ||
    isTestProviderValue(reference.connectionId)
  );
}

/** True when a capability result's provider/model identifies test output. */
export function isTestProviderOutput(
  provider: string | null | undefined,
  model?: string | null,
): boolean {
  return isTestProviderReference({ provider, model });
}

export function providerClass(reference: ProviderReference): "production" | "test" {
  return isTestProviderReference(reference) ? "test" : "production";
}
