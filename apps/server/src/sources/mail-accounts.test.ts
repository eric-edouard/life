import { expect, test } from "bun:test";
import { readOwnMailAccounts } from "./mail-accounts";
import { accountOf } from "./normalize";

test("his mail accounts: the ones Gmail reads, with Mail's aliases, then Mail's others", () => {
  const mail = () => [
    {
      address: "me@work.test",
      addresses: ["alias@work.test", "me@work.test"],
      id: "A",
      name: "Work",
    },
    // iCloud signed in with his Gmail address: that one is Gmail's.
    {
      address: "me@icloud.test",
      addresses: ["me@home.test", "me@icloud.test"],
      id: "B",
      name: "iCloud",
    },
    { addresses: [], id: "C", name: "On a server with no address" },
  ];
  const gmail = () => ["me@work.test", "me@home.test"];
  expect(readOwnMailAccounts(gmail, mail)).toEqual([
    { address: "me@work.test", addresses: ["alias@work.test", "me@work.test"] },
    { address: "me@home.test", addresses: ["me@home.test"] },
    { address: "me@icloud.test", addresses: ["me@icloud.test"] },
  ]);
  // Mail unreadable (none, `readMailAccountsOrNone`): Gmail's alone.
  expect(readOwnMailAccounts(gmail, () => []).map((a) => a.address)).toEqual(
    gmail()
  );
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
