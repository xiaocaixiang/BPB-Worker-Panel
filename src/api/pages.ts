import { safeError } from '@common';
import { getGlobals } from '@settings';

// The budget has to stay small: a Pages hosted panel runs this wait inside its own request, and the
// deployment is already created by the POST above. Overrunning the request only hides the outcome from
// the UI while the deployment keeps building anyway.
const PAGES_POLL_ATTEMPTS = 4;
const PAGES_POLL_INTERVAL_MS = 5000;

async function getPagesProductionBranch(projectName: string): Promise<string> {
    const { accID, apiToken } = getGlobals();

    try {
        const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accID}/pages/projects/${projectName}`, {
            headers: { 'Authorization': `Bearer ${apiToken}` }
        });

        const data: any = await res.json();
        return data?.result?.production_branch || 'main';
    } catch {
        return 'main';
    }
}

export async function deployPages(script: string) {
    const { accID, apiToken, mainDomain } = getGlobals();
    const projectName = mainDomain.split('.')[0];
    // Uploading without a branch creates a preview deployment, which never replaces
    // the production Worker, so embedded settings would silently stay unchanged.
    const branch = await getPagesProductionBranch(projectName);
    const uploadForm = new FormData();
    uploadForm.append('manifest', '{}');
    uploadForm.append('branch', branch);
    uploadForm.append(
        '_worker.js',
        new Blob([script], { type: 'application/javascript' }),
        '_worker.js'
    );

    let deployment: any;

    try {
        const deployRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accID}/pages/projects/${projectName}/deployments`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${apiToken}` },
            body: uploadForm
        });

        const deployData: any = await deployRes.json();
        if (!deployData.success) throw new Error(deployData?.errors?.[0]?.message || JSON.stringify(deployData.errors));
        deployment = deployData.result;
    } catch (error) {
        throw new Error(`Failed to create Pages deployment: ${safeError(error)}`);
    }

    if (deployment?.id) await waitForPagesDeployment(projectName, deployment.id);
}

// Pages deployments are asynchronous. Wait until it becomes production so the panel
// can report a real failure instead of a false success.
async function waitForPagesDeployment(projectName: string, deploymentId: string): Promise<void> {
    const { accID, apiToken } = getGlobals();

    for (let attempt = 0; attempt < PAGES_POLL_ATTEMPTS; attempt++) {
        await new Promise(resolve => setTimeout(resolve, PAGES_POLL_INTERVAL_MS));

        try {
            const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accID}/pages/projects/${projectName}/deployments/${deploymentId}`, {
                headers: { 'Authorization': `Bearer ${apiToken}` }
            });

            const data: any = await res.json();
            const status = data?.result?.status;

            if (status === 'created') return;
            if (status === 'failed' || status === 'cancelled') {
                throw new Error(`Pages deployment ${status}`);
            }
        } catch (error) {
            if (error instanceof Error && error.message.startsWith('Pages deployment')) throw error;
        }
    }

    console.warn(`Pages deployment ${deploymentId} is still building after ${PAGES_POLL_ATTEMPTS * PAGES_POLL_INTERVAL_MS / 1000}s.`);
}

export async function getPagesDomains(): Promise<string[]> {
    const { accID, apiToken, mainDomain } = getGlobals();
    const projectName = mainDomain.split('.')[0];

    try {
        const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accID}/pages/projects/${projectName}/domains`, {
            headers: { 'Authorization': `Bearer ${apiToken}` }
        });

        const data: any = await res.json();
        if (!data.success) throw new Error(data?.errors?.[0]?.message);
        return data.result.map((r: any) => r.hostname);
    } catch (error) {
        throw new Error(`Failed to get Pages project domains: ${safeError(error)}`);
    }
}

export async function setPagesDomain(domain: string) {
    const { accID, apiToken, mainDomain } = getGlobals();
    const projectName = mainDomain.split('.')[0];

    try {
        const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accID}/pages/projects/${projectName}/domains`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                name: domain
            })
        });

        const data: any = await res.json();
        if (!data.success) throw new Error(data?.errors?.[0]?.message);
    } catch (error) {
        throw new Error(`Failed to set Pages project domain: ${safeError(error)}`);
    }
}

export async function deletePagesProject() {
    const { accID, apiToken, mainDomain } = getGlobals();
    const projectName = mainDomain.split('.')[0];
    console.log(mainDomain)

    try {
        const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accID}/pages/projects/${projectName}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${apiToken}` }
        });

        const data: any = await res.json();
        if (!data.success) throw new Error(data?.errors?.[0]?.message);
    } catch (error) {
        throw new Error(`Failed to delete pages project: ${safeError(error)}`);
    }
}