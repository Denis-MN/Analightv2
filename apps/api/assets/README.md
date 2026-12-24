# Bundled files for the API

## breached-passwords.bin

The offline list of breached passwords, used beside the Pwned Passwords service and on its own when that is down (REQ-ACC-12, SEC-C-33).

- 100,000 entries of 8 bytes each, sorted. Each is the start of the SHA-1 of a lower case password. There are no readable passwords here.
- Source: `Passwords/Common-Credentials/Pwdb_top-1000000.txt` in [SecLists](https://github.com/danielmiessler/SecLists), commit `66bc23da38eb2bac96c8e0d8b4c661069cfc2355`.
- Source SHA-256: `e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8`.
- Kept: the 100,000 most common with 10 characters or more.
- To rebuild: `node scripts/build-breached-list.mjs <path to the source file>`.

SecLists is under this licence:

```text
MIT License

Copyright (c) 2018 Daniel Miessler

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
