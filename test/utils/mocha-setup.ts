import { use } from "chai"
import chaiAsPromised from "chai-as-promised"
import { bigintPlugin, customErrorPlugin } from "./matchers"

// Registered once for the whole run, so specs that skip describeWithFixture
// get the same assertions.
use(chaiAsPromised)
use(customErrorPlugin)
use(bigintPlugin)
