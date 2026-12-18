import type { ReactElement, ReactNode } from 'react'

export interface SettingsEmptyAction {
  label: string
  onClick: () => void
  disabled?: boolean
}

export interface SettingsEmptyStateProps {
  icon: ReactNode
  title: string
  body: string
  action?: SettingsEmptyAction
}

/** One empty-state skeleton for every settings card: icon, title, one sentence, at most one primary action. */
export function SettingsEmptyState({ icon, title, body, action }: SettingsEmptyStateProps): ReactElement {
  return (
    <div className="settings-empty-state" role="status">
      <span className="settings-empty-state-icon" aria-hidden="true">
        {icon}
      </span>
      <p className="settings-empty-state-title">{title}</p>
      <p className="settings-empty-state-body">{body}</p>
      {action === undefined ? null : (
        <button
          className="primary settings-empty-state-action"
          disabled={action.disabled === true}
          onClick={action.onClick}
          type="button"
        >
          {action.label}
        </button>
      )}
    </div>
  )
}
