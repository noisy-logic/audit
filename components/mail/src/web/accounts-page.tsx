/** The person's mail accounts (`/accounts`), or connecting the first one. */
import { solid } from "@audit/component-sdk/web/solid"
import { AccountsScreen } from "./accounts.tsx"
import { MailScope } from "./app.tsx"

const AccountsPage = () => (
  <MailScope>
    <AccountsScreen />
  </MailScope>
)

export default solid(AccountsPage)
