#!/usr/bin/env bash
# Prints the fingerprint of the recipe the VM was prepared for, and fails when its preparation never
# finished. A VM marked before fingerprints were kept prints nothing, which no recipe matches.
cat "$HOME/.sbx/prepared"
