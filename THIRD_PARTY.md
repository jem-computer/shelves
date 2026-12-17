# Third-party notices

The [MIT license](LICENSE) applies to original Shelves code and artwork. Third-party materials retain their own licenses.

## Room assets

[Poly Haven](https://polyhaven.com/license) provides these assets under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

| Local file | Source |
| --- | --- |
| public/forest.jpg | [Misty Pines](https://polyhaven.com/a/misty_pines) |
| public/walnut.jpg | [Natural Walnut Veneer](https://polyhaven.com/a/natural_walnut_veneer) |

The demo books and jacket designs are fictional works created for Shelves. The demo video features these books and original instrumental music.

## Software in the web build

Vite generates `dist/THIRD_PARTY_NOTICES.txt` from the packages included in the build. The file includes the copyright and permission notices for Effect, Effect UI, Effect Cassowary, Three.js and Lucide, including the icons derived from Feather. The running web interface serves it at `/THIRD_PARTY_NOTICES.txt`. The Mac build copies it, this file and the Shelves license into `Shelves.app/Contents/Resources`.

## Local runtime and tools

The source distribution includes package manifests. The developer installs dependencies with npm and installs Node.js, Poppler and the macOS developer tools separately. See each installed package for its license, including the native libraries used by Sharp. If you redistribute a runtime or other binaries, review those components separately and include their applicable notices.
