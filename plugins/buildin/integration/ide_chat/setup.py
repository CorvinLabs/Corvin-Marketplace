from setuptools import setup

# The plugin's Python side is only the CorvinOS loader shim (provider.py); the IDE clients are
# JavaScript (VS Code) and Java (JetBrains) and ship as built packages under dist/.
setup(
    name="corvin-ide-chat",
    version="0.6.108",
    description="CorvinOS chat for VS Code and JetBrains IDEs",
    license="Apache-2.0",
    py_modules=[],
    python_requires=">=3.11",
)
