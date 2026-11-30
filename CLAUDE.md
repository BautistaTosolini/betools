# betools

## Datos de clientes: nunca reales

Este repositorio es público. **No usar información real de clientes** al desarrollar, escribir pruebas o
fixtures, ni al sacar capturas. Eso incluye:

- nombres de clientes y de sus proyectos, productos o carpetas (`~/workdir/clients/<cliente>`);
- keys y números de tickets de Jira reales;
- cuentas AWS, endpoints, ARNs, hostnames y nombres de recursos;
- nombres de personas, correos y rutas personales;
- texto copiado de sesiones o transcripciones reales.

Usar siempre datos ficticios: clientes como Acme, Globex, Initech, Umbrella o Hooli; tickets como `OPS-123`,
`ACME-7` o `DATA-14`; rutas como `/home/user/workdir/clients/acme`.

Las capturas (README, `docs/screenshots/`, pruebas e2e) se generan con la instancia de prueba aislada, con
datos ficticios, nunca con la app real del usuario ni con sesiones reales.

Antes de commitear, revisar el diff buscando nombres de clientes o tickets reales. Si algo se coló en un commit
ya pusheado, no basta con otro commit que lo corrija: hay que limpiarlo de la historia.
