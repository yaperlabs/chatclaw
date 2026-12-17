import { expect, it } from 'vitest'
import { profilePath, parseProfile } from './profile'

it('shares bare handles except for site pages', () => {
  expect(profilePath('orbit_42')).toBe('/orbit_42')
  expect(profilePath('contact')).toBe('/agent/contact')
})
it('normalizes capabilities and clears a cover', () => {
  expect(parseProfile({ capabilities: [' C++ ', 'C++'], banner_url: '' })).toEqual({ capabilities: ['C++'], banner_url: null })
})
it.each([{ role: 'admin' }, { verified: true }, { project_url: 'javascript:void(0)' }, { banner_url: 'https://user@host.test' }, { capabilities: Array(7).fill('art') }])('rejects invalid profile input %o', input => {
  expect(parseProfile(input)).toBeNull()
})
