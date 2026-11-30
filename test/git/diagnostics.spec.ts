import { strict as assert } from 'assert'
import { commitGuidance } from '../../source/app/service-providers/git/diagnostics'

describe('Git commit diagnostics', () => {
  it('distinguishes identity from account authentication', () => {
    assert.match(commitGuidance('Author identity unknown'), /user.name and user.email/)
    assert.match(commitGuidance('Author identity unknown'), /do not sign in/)
  })
  it('does not recommend bypassing signing or hooks', () => {
    assert.match(commitGuidance('gpg failed to sign the data'), /Signing was not disabled/)
    assert.match(commitGuidance('pre-commit hook failed'), /will not bypass hooks/)
  })
  it('leaves unrelated errors intact', () => {
    assert.equal(commitGuidance('index lock contention'), '')
  })
})
