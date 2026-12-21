"""
يُحمَّل تلقائياً من بايثون (عبر PYTHONPATH) عند تشغيل البوت من لوحة الإدارة.
يربط أي discord.Client بلوحة الحالة بدون تعديل كود البوت.
"""
import importlib.abc
import importlib.util
import sys


def _patch(module):
    client_cls = getattr(module, "Client", None)
    if client_cls is None or getattr(client_cls, "_managed_patched", False):
        return
    orig_init = client_cls.__init__

    def __init__(self, *args, **kwargs):
        orig_init(self, *args, **kwargs)
        try:
            import managed

            managed.attach(self)
        except Exception as e:  # لا نكسر البوت بسبب المساعد
            print("[managed]", e, file=sys.stderr)

    client_cls.__init__ = __init__
    client_cls._managed_patched = True


class _Finder(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path=None, target=None):
        if name != "discord":
            return None
        try:
            sys.meta_path.remove(self)
        except ValueError:
            pass
        spec = importlib.util.find_spec(name)
        if spec is None or spec.loader is None or not hasattr(spec.loader, "exec_module"):
            return spec
        loader = spec.loader
        orig_exec = loader.exec_module

        def exec_module(module):
            orig_exec(module)
            try:
                _patch(module)
            except Exception as e:
                print("[managed]", e, file=sys.stderr)

        loader.exec_module = exec_module
        return spec


if "discord" not in sys.modules:
    sys.meta_path.insert(0, _Finder())
