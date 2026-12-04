import { expect, test } from "bun:test";
import { accountOf, readOwnMailAccounts } from "./mail-accounts";

test("his mail accounts: Mail's by their sign-in address, then the ones Gmail reads that Mail doesn't", () => {
  const mail = () => [
    {
      address: "me@work.test",
      addresses: ["alias@work.test", "me@work.test"],
      id: "A",
      name: "Work",
    },
    { addresses: [], id: "B", name: "On a server with no address" },
  ];
  const gmail = () => ["me@work.test", "me@home.test"];
  expect(readOwnMailAccounts(gmail, mail)).toEqual([
    { address: "me@work.test", addresses: ["alias@work.test", "me@work.test"] },
    { address: "me@home.test", addresses: ["me@home.test"] },
  ]);
  // Mail unreadable (none, `readMailAccountsOrNone`): Gmail reads every account it holds.
  expect(readOwnMailAccounts(gmail, () => [])).toEqual([
    { address: "me@work.test", addresses: ["me@work.test"] },
    { address: "me@home.test", addresses: ["me@home.test"] },
  ]);
});

test("an address is the account it names before one it is an alias of", () => {
  const accounts = [
    // iCloud signed in with his Gmail address: known by the address it sends from.
    {
      address: "me@icloud.test",
      addresses: ["me@gmail.test", "me@icloud.test"],
    },
    { address: "me@gmail.test", addresses: ["me@gmail.test"] },
  ];
  expect(accountOf("Me@Gmail.test", accounts)).toBe("me@gmail.test");
  expect(accountOf("me@icloud.test", accounts)).toBe("me@icloud.test");
  expect(accountOf("ana@example.com", accounts)).toBeUndefined();
});
