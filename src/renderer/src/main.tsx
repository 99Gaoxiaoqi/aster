import { createRoot } from 'react-dom/client'
import App from './App'
import { installFocusModality } from './focus-modality'
import './styles.css'

// Once, before the first render: every focus ring in styles.css is gated on the modality this sets.
installFocusModality()

const root = document.getElementById('root')
if (!root) throw new Error('Aster shell root is missing.')
// Dev-only scene setter for the agent panel (`docs/panel-fixture.md`). In a normal build the constant
// is the literal `false`, so Rollup drops this branch and never emits the chunk it imports.
if (__ASTER_PANEL_FIXTURE__) void import('./dev/panel-fixture')
createRoot(root).render(<App />)
