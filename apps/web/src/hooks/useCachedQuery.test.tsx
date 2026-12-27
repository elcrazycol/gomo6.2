import { describe, it, expect, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { useCachedQuery } from "./useCachedQuery";
import { clearQueryCache, getCached } from "@/integrations/api/queryCache";

const seen: Array<string | undefined> = [];

function Probe({ cacheKey }: { cacheKey: string }) {
  const { data } = useCachedQuery<string>(cacheKey, () => new Promise(() => {}), {
    ttlMs: 60_000,
  });
  seen.push(data);
  return <div data-testid="value">{data ?? "loading"}</div>;
}

describe("useCachedQuery", () => {
  beforeEach(async () => {
    clearQueryCache();
    seen.length = 0;
    await getCached("q:u1", async () => "alice", { ttlMs: 60_000 });
    await getCached("q:u2", async () => "bob", { ttlMs: 60_000 });
  });

  it("renders the warm value of the new key on the very first frame after a key switch", () => {
    const { rerender, getByTestId } = render(<Probe cacheKey="q:u1" />);
    expect(getByTestId("value").textContent).toBe("alice");

    seen.length = 0;
    rerender(<Probe cacheKey="q:u2" />);

    // The old implementation kept the previous key's data in state until the
    // effect ran, painting one frame of the previous user's value.
    expect(seen[0]).toBe("bob");
    expect(getByTestId("value").textContent).toBe("bob");
  });
});
