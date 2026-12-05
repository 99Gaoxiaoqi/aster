import type { ConfirmAction } from '../../shared/types'

/**
 * One action id → the catalog key for its word.
 *
 * The permission card and the permissions list both show an action by name. Two copies of this map
 * would eventually name the same action differently in the two places that describe one grant.
 */
export const ACTION_KEY: Record<ConfirmAction, string> = {
  send: 'permission.action.send',
  post: 'permission.action.post',
  submit: 'permission.action.submit',
  pay: 'permission.action.pay',
  delete: 'permission.action.delete',
  upload: 'permission.action.upload',
  run: 'permission.action.run'
}
