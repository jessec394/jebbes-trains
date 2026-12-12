import os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, ROOT)

from core import paths
from core.datafile import load_namespace, format_simplified_map
from core.fileio import atomic_write

if __name__ == '__main__': atomic_write(paths.SIMPLE_FILE, format_simplified_map(load_namespace(paths.SIMPLE_FILE)))