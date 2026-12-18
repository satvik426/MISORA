"""MISORA: local AI desktop assistant."""
import os

# Privacy default: tell every library that honours it not to send usage data.
# Set DO_NOT_TRACK=0 in the environment before starting to override.
os.environ.setdefault("DO_NOT_TRACK", "1")
