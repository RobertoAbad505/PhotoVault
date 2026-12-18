"""Platform adapters used by PhotoVault front ends."""

from photovault.platform.filesystem import FilesystemAdapter, LocalFilesystemAdapter

__all__ = ["FilesystemAdapter", "LocalFilesystemAdapter"]
