import { createRoot } from 'react-dom/client'
import App from './App'
import { installFocusModality } from './focus-modality'
import './styles.css'

// Once, before the first render: every focus ring in styles.css is gated on the modality this sets.
installFocusModality()

const root = document.getElementById('root')
if (!root) throw new Error('Aster shell root is missing.')
createRoot(root).render(<App />)
