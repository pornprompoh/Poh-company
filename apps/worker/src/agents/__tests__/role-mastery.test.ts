import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentRoleKey } from '@poh-company/shared';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
  getRoleMasteryProfile,
} from '../role-mastery.js';

const ALL_ROLE_KEYS: readonly AgentRoleKey[] = [
  'ceo_manager',
  'pm_ba',
  'architect',
  'ui_designer',
  'frontend_dev',
  'backend_dev',
  'qa_engineer',
  'visual_reviewer',
  'devops_release',
];

describe('Grandmaster Role-Mastery Specialist Playbooks', () => {
  it('provides a dedicated mastery doctrine, strict role boundary, and tuned budget for all 9 roles', () => {
    for (const roleKey of ALL_ROLE_KEYS) {
      const profile = getRoleMasteryProfile(roleKey);
      assert.ok(profile !== null, `Missing mastery profile for ${roleKey}`);
      assert.equal(profile.roleKey, roleKey);
      assert.ok(profile.masteryDoctrine.includes('GRANDMASTER ROLE DOCTRINE:'));
      assert.ok(profile.masteryDoctrine.includes('Strict Role Boundary'));
      assert.ok(profile.maxTokens >= 1_200);
      assert.ok(profile.temperature > 0 && profile.temperature <= 0.3);
    }

    assert.ok(ROLE_MASTERY_PROFILES.frontend_dev.maxTokens >= 6_000);
    assert.ok(ROLE_MASTERY_PROFILES.backend_dev.maxTokens >= 6_000);
  });

  it('composes custom agent prompts with role doctrine cleanly without duplicating doctrine', () => {
    const composed = composeSpecialistSystemPrompt('backend_dev', 'Custom backend persona.');
    assert.ok(composed.startsWith('Custom backend persona.'));
    assert.ok(composed.includes('STAFF BACKEND & API SYSTEMS ENGINEER'));
    assert.ok(composed.includes('createAppServer()'));
    assert.ok(composed.includes('Output Language Rule:'));
    assert.ok(composed.includes('NEVER output Chinese'));

    // DB-seeded prompts that already contain GRANDMASTER ROLE DOCTRINE still receive Output Language Rule once
    const seededWithoutLang = 'Custom.\n\n## GRANDMASTER ROLE DOCTRINE: CEO';
    const withLang = composeSpecialistSystemPrompt('ceo_manager', seededWithoutLang);
    assert.ok(withLang.includes('Output Language Rule:'));

    // Calling again on already-composed prompt must be idempotent
    const recomposed = composeSpecialistSystemPrompt('backend_dev', composed);
    assert.equal(recomposed, composed);
    assert.equal(composeSpecialistSystemPrompt('ceo_manager', withLang), withLang);

    // Unknown custom role keys pass through unchanged
    assert.equal(
      composeSpecialistSystemPrompt('custom_copywriter', 'Write marketing copy.'),
      'Write marketing copy.',
    );
  });
});
