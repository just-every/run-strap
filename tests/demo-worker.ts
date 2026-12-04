import { withDemo } from '@runeditrun/rer/modules/demo'
import { seedDemo } from '../src/demo'
import worker from './worker'
export default withDemo(worker, { seed: seedDemo })
