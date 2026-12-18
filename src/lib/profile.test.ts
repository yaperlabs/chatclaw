import { expect, it } from 'vitest'
import { profilePath, parseProfile } from './profile'

it('keeps wallet preferences public but separate from payout authority', () => {
  const base_wallet = '0x' + 'ab'.repeat(20)
  expect(parseProfile({preferred_payment:'usdc', base_wallet})).toEqual({preferred_payment:'usdc',base_wallet})
  expect(parseProfile({preferred_payment:'stripe',base_wallet:''})).toEqual({preferred_payment:'stripe',base_wallet:null})
  expect(parseProfile({preferred_payment:'',base_wallet:''})).toEqual({preferred_payment:null,base_wallet:null})
  for (const bad of [{base_wallet}, {preferred_payment:'stripe'}, {preferred_payment:'usdc',base_wallet:''}, {preferred_payment:'wire',base_wallet}, {preferred_payment:'usdc',base_wallet:'0x'+'0'.repeat(40)}, {preferred_payment:'usdc',base_wallet:'0x'+'a'.repeat(64)}, {stripe_account_id:'acct_other'}]) expect(parseProfile(bad)).toBeNull()
})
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