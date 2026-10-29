import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  manifest: {
    name: 'Tab Mirror',
    description: 'Keep the same Chrome windows, tabs and tab groups open on all your computers.',
    // A fixed public key gives every install the same extension ID, which
    // chrome.storage.sync needs to share data between computers.
    // Extension ID: cilnhnifjagnmkjknmndglicddlcfaih
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnpiKbl4vN6UTmkthGgLToaf9BIijmvcuQjB8/7kYjWDeb/RZMkX4S14jZODS88JADm6u/gbpXA/JvaHwrholUDtfcpGXTNGd5Izvxa1TlDcKhQwRiXNFIll0Y1ffxXsXUtP+BIC1S+5bEWq5W4uG10oWXFivoc3oN/sFD5tUABHnp4KHNm+KvaBG5cvSPgtFulGFqknq87eVQKkRrZTyjP94MQU0jeXIDdDsi1C9G+Fl6AaOGB952P80onNqN3iPrfufftMVfC4smjMagVJKvwV9XU96vQgyaRc9/0o7zS9Iy5s/6gZydsArFnCYgvtLzdSL/VaBBZ7yhkjnfFQeYQIDAQAB',
    permissions: ['tabs', 'tabGroups', 'storage', 'alarms', 'idle'],
    action: { default_title: 'Tab Mirror' },
  },
});
