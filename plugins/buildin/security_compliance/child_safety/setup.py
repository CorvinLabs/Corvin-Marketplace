from setuptools import setup

setup(
    name="corvin-child-safety",
    version="1.0.0",
    description="Child Safety (parental controls) for CorvinOS",
    license="Apache-2.0",
    py_modules=["provider"],
    install_requires=["pyyaml"],
    python_requires=">=3.11",
)
