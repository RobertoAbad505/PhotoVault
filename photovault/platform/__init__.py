"""Platform adapters used by PhotoVault front ends."""

from photovault.platform.filesystem import FilesystemAdapter, LocalFilesystemAdapter
from photovault.platform.folder_dialog import select_folder

__all__ = ["FilesystemAdapter", "LocalFilesystemAdapter", "select_folder"]
