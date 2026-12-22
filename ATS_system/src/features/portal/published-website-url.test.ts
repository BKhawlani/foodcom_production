import { describe, expect, it } from 'vitest'
import { getPublishedWebsiteUrl } from './published-website-url'

describe('published website URL', () => {
  it.each(['localhost', '127.0.0.1', '::1'])('uses the canonical local website URL from %s', hostname => {
    expect(getPublishedWebsiteUrl(hostname)).toBe('http://localhost:4340/')
  })
  it('uses the configured public production domain', () => {
    expect(getPublishedWebsiteUrl('admin.foodcom.example', 'https://foodcom.sa')).toBe('https://foodcom.sa/')
    expect(getPublishedWebsiteUrl('admin.foodcom.example', 'https://aws-current.example/')).toBe('https://aws-current.example/')
  })
  it.each(['http://localhost:4340', 'https://localhost', 'javascript:alert(1)', ''])('rejects unsafe production URL %s', value => {
    expect(() => getPublishedWebsiteUrl('admin.foodcom.example', value)).toThrow()
  })
})
