// `orca plugin check` renders the panel once per scenario. The worker here reads the real
// `adb devices` (read-only); the buttons are never pressed.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  live: {}
})
