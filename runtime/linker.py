#!/usr/bin/env python3
import os
import sys

args = sys.argv[1:]
if '-l:libstdc++.a' in args:
    args = [arg for arg in args if arg != '-lstdc++']
os.execv('/usr/bin/clang++', ['clang++', *args])
