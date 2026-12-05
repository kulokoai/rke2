\# Generate the secret first (do this once, anywhere)

You need one shared secret string that both services will use. Generate it on any machine with openssl (Linux host or Git Bash on Windows):

&#x20;openssl rand -base64 48

&#x20;

\## Shape B — Kubernetes (if you're deployed that way)

On any machine with kubectl access to the cluster:

kubectl create secret generic ingestion-callback \\

&#x20; --from-literal=secret="<paste the secret here>" \\

&#x20; --namespace=<your namespace>

Then edit both Deployments (kuloko-ui and node-red) to mount it:

&#x20;       env:

&#x20;         - name: INGESTION\_CALLBACK\_SECRET

&#x20;           valueFrom:

&#x20;             secretKeyRef:

&#x20;               name: ingestion-callback

&#x20;               key: secret

Add only to the node-red Deployment:

&#x20;         - name: BFF\_CALLBACK\_URL

&#x20;           value: "http://kuloko-ui.<namespace>.svc.cluster.local:3000"

Then kubectl rollout restart deployment kuloko-ui node-red -n <namespace>.

