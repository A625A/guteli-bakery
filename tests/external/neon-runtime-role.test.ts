import { it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { runNeonRuntimeRoleTest } from '../../scripts/database/test-neon-runtime-role';

it('upgrades only the assigned empty Neon branch and verifies a real restricted pooled LOGIN', async () => {
  await runNeonRuntimeRoleTest();
});
