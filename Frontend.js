const resourceValueMultiplier = 1000;
//##
var unlockedTiers = 9;
//
var selectedEnergySourceIndex = 2;
var selectableEnergySourceIndeces = getAvailableEnergySourceIndeces();
var selectableEnergySourceNames = getAvailableEnergySourceNames();
//
var wantedMaterial;
var amountOfWantedMaterialPerMinute;
var selectableProducts = getAvailableProductsIndeces();
//
var resourceValues = getDefaultResourceValue();
var availableResources = getAvailableResourceIndeces();
var neededResourcesAmounts = [];
//
var keepInLineWithFollowingCraftingSteps = false;
var considerByproductAsInput = true;
var considerPowerCost = true;
var showResourceProduction = false;
var maxCraftingTreeColumn = 0;

function updateUnlockedTiers() {
    unlockedTiers = parseInt(document.getElementById("unlockedTiers").value);
    // since more crafting recipes may have been unlocked selectedEfficiencyIndexPerMaterial would be desynched
    selectedEfficiencyIndexPerMaterial = new Map();
    selectableProducts = getAvailableProductsIndeces();
    selectableEnergySourceIndeces = getAvailableEnergySourceIndeces();
    selectableEnergySourceNames = getAvailableEnergySourceNames();
    //
    loadSelectOptions();
    loadPreSets();
    //
    updateVariablesFromInput();
}

function updateVariablesFromInput() {
    selectedEnergySourceIndex = parseInt(document.getElementById("energySource").value);
    wantedMaterial = parseInt(document.getElementById("wantedMaterial").value);
    amountOfWantedMaterialPerMinute = parseFloat(document.getElementById("wantedMaterialAmount").value) || 0;
    considerByproductAsInput = document.getElementById("considerByproductAsInput").checked;
    considerPowerCost = document.getElementById("considerPowerCost").checked;
    showResourceProduction = document.getElementById("showResourceProduction").checked;
    //
    var table = document.getElementById("resourceValueTable");
    for (let i = 0; i < availableResources.length; i++) {
        resourceValues[i] = {
            materialIndex: availableResources[i],
            value: parseFloat(table.rows[i].cells[1].children[0].value) || 0
        }
    }
    //
    fillCraftingTree();
}

// Chosen position in the recipe ranking per material, the cheapest recipe (0) is used by default
var selectedEfficiencyIndexPerMaterial = new Map();
function updateSelectedEfficiencyIndexFor(materialIndex, selectElement) {
    selectedEfficiencyIndexPerMaterial.set(materialIndex, parseInt(selectElement.value));
    fillCraftingTree();
}

function getCalculationSettings() {
    return {
        unlockedTiers: unlockedTiers,
        energySourceIndex: selectedEnergySourceIndex,
        considerPowerCost: considerPowerCost,
        considerByproducts: considerByproductAsInput,
        resourceValues: resourceValues
    };
}

function fillCraftingTree() {
    var crafting = calculateCrafting(wantedMaterial, amountOfWantedMaterialPerMinute, selectedEfficiencyIndexPerMaterial, getCalculationSettings());
    neededResourcesAmounts = crafting.neededResources;
    if (!showResourceProduction) {
        removeResourceProduction(crafting.tree);
        // Without the extraction steps another chain can be the longest one
        sortByChainLength(crafting.tree);
    }
    // clear out
    maxCraftingTreeColumn = 0;
    var table = document.getElementById("craftingTreeTable");
    table.innerHTML = '';
    addRowToCraftingTree(table, getTreeDepth(crafting.tree));
    //
    var [, detailsCell] = addNodeToCraftingTreeColumn(0, 0, crafting.tree, crafting.rankings);
    if (!crafting.isPossible) {
        detailsCell.innerHTML += '<b>Not possible with these recipes and this energy source</b><br>';
    }
    //
    fillNeededResourcesTable();
}

function removeResourceProduction(node) {
    node.children = node.children.filter(child => !materials[child.materialIndex].isResource);
    node.children.forEach(removeResourceProduction);
}

function addRowToCraftingTree(table, numberOfColumns) {
    let row = table.insertRow();
    for (let i = 0; i < numberOfColumns; i++) {
        row.insertCell(i);
    }
}

function roundTo2Decimals(number) {
    return Math.round(number * 100) / 100;
}

function findCraftingTreeOffset(table, columnIndex, offset) {
    for (let i = offset; i < table.rows.length; i++) {
        // Dont override other cells in the same column
        if (table.rows[i].cells[columnIndex].innerHTML) {
            offset = i + 2;
            continue;
        }
        // Keep in line with follow up crafting steps, if wanted
        if (keepInLineWithFollowingCraftingSteps) {
            for (let j = 1; j < maxCraftingTreeColumn - columnIndex; j++) {
                if (table.rows[i].cells[columnIndex + j].innerHTML) {
                    offset = i + 2;
                }
            }
        }
    }
    return offset;
}

// Highlights the crafting step under the mouse together with all steps that are needed for it
function addHighlightOnHover(stepCells, cellsToHighlight) {
    stepCells.forEach(cell => {
        cell.onmouseenter = () => cellsToHighlight.forEach(element => element.classList.add("highlighted-step"));
        cell.onmouseleave = () => cellsToHighlight.forEach(element => element.classList.remove("highlighted-step"));
    });
}

// Adds a crafting step and all steps before it.
// Returns all added cells, beginning with the title and the details of the step itself
function addNodeToCraftingTreeColumn(columnIndex, offset, node, rankings) {
    var table = document.getElementById("craftingTreeTable");
    maxCraftingTreeColumn = Math.max(maxCraftingTreeColumn, columnIndex);
    offset = findCraftingTreeOffset(table, columnIndex, offset);
    while (table.rows.length <= offset + 1) {
        addRowToCraftingTree(table, table.rows[0].cells.length);
    }
    var titleCell = table.rows[offset].cells[columnIndex];
    var detailsCell = table.rows[offset + 1].cells[columnIndex];
    var cells = [titleCell, detailsCell];
    addHighlightOnHover([titleCell, detailsCell], cells);
    if (node.recipeIndex < 0) {
        titleCell.innerHTML = materials[node.materialIndex].name;
        detailsCell.innerHTML = 'No usable recipe unlocked<br>';
        return cells;
    }
    titleCell.appendChild(createRecipeSelect(node, rankings.get(node.materialIndex)));
    detailsCell.innerHTML = getCraftingStepDetails(node);
    node.children.forEach(child =>
        cells.push(...addNodeToCraftingTreeColumn(columnIndex + 1, keepInLineWithFollowingCraftingSteps ? offset : 0, child, rankings)));
    return cells;
}

function createRecipeSelect(node, ranking) {
    var selectElement = document.createElement("select");
    for (let i = 0; i < ranking.length; i++) {
        var option = document.createElement("option");
        option.value = i;
        option.text = recipes[ranking[i].recipeIndex].name + " (" + getValueCostText(ranking[i].valueCost, ranking[0].valueCost) + ")";
        selectElement.appendChild(option);
    }
    selectElement.value = ranking.findIndex(entry => entry.recipeIndex === node.recipeIndex);
    selectElement.onchange = function () { updateSelectedEfficiencyIndexFor(node.materialIndex, selectElement); };
    return selectElement;
}

function getValueCostText(valueCost, lowestValueCost) {
    if (valueCost === Infinity) {
        return "not possible";
    }
    var relativeValueEfficiency = valueCost > 0 ? Math.round(lowestValueCost / valueCost * 1000) / 10 : 100;
    return roundTo2Decimals(valueCost) + " | " + relativeValueEfficiency + "%";
}

function getCraftingStepDetails(node) {
    var recipe = recipes[node.recipeIndex];
    var machine = machines[recipe.machine];
    var numberOfMachines = node.craftsPerMinute * recipe.craftingTime_s / 60;
    var outputs = recipe.output.map((materialIndex, i) =>
        roundTo2Decimals(recipe.outputQuantity[i] * node.craftsPerMinute) + '/min ' + materials[materialIndex].name);
    var inputs = node.inputs.map(input => {
        var text = roundTo2Decimals(input.quantity) + '/min ' + materials[input.materialIndex].name;
        if (input.byproductQuantity > calculationTolerance * input.quantity) {
            text += ' (' + roundTo2Decimals(input.byproductQuantity) + ' from byproducts)';
        }
        return input.isLoop ? text + ' (loop)' : text;
    });
    var details = '<b>Output</b>: ' + outputs.join(', ') + '<br>'
        + '<b>Input</b>: ' + (inputs.join(', ') || '-') + '<br>'
        + '<b>Machines</b>: ' + roundTo2Decimals(numberOfMachines) + 'x ' + machine.name + '<br>'
        + '<b>Power</b>: ' + roundTo2Decimals(numberOfMachines * machine.powerConsumption_mw) + 'MW<br>';
    if (!node.isPossible) {
        details += '<b>This loop consumes everything it produces</b><br>';
    }
    return details;
}

function instantiateElements() {
    loadSelectOptions();
    loadPreSets();
    loadResourceValueTable();
    instantiateNeededResourcesTable();
}

function loadSelectOptions() {
    // Materials
    //remove old options
    var selectElement = document.getElementById('wantedMaterial');
    var i, L = selectElement.options.length - 1;
    for (i = L; i >= 0; i--) {
        selectElement.remove(i);
    }
    // populate new options
    for (let i = 0; i < selectableProducts.length; i++) {
        var option = document.createElement("option");
        option.value = selectableProducts[i];
        option.text = materials[selectableProducts[i]].name;
        // then append it to the select element
        selectElement.appendChild(option);
    }
    // Energy Sources
    // remove old options 
    var selectElement = document.getElementById('energySource');
    var i, L = selectElement.options.length - 1;
    for (i = L; i >= 0; i--) {
        selectElement.remove(i);
    }
    //
    for (let i = 0; i < selectableEnergySourceIndeces.length; i++) {
        var option = document.createElement("option");
        option.value = selectableEnergySourceIndeces[i];
        option.text = selectableEnergySourceNames[i];
        // then append it to the select element
        selectElement.appendChild(option);
    }
}

function loadPreSets() {
    // Keep the energy source if it is still unlocked, else use coal or the first one
    var energySourceToSelect = [selectedEnergySourceIndex, 2].find(index => selectableEnergySourceIndeces.includes(index));
    document.getElementById('energySource').value = energySourceToSelect ?? selectableEnergySourceIndeces[0];
    for (let i = 0; i < selectableProducts.length; i++) {
        if (selectableProducts[i] == wantedMaterial) {
            var wantedMaterialSelect = document.getElementById('wantedMaterial');
            wantedMaterialSelect.value = wantedMaterial;
        }
    }
}

function loadResourceValueTable() {
    var table = document.getElementById("resourceValueTable");
    table.innerHTML = ""; //clear the table
    for (let i = 0; i < availableResources.length; i++) {
        let row = table.insertRow();

        let resource = row.insertCell(0);
        resource.innerHTML = materials[availableResources[i]].name;
        resource.contentEditable = false;

        let valueCell = row.insertCell(1);
        var input = document.createElement("input");
        input.type = "number";
        input.min = "0";
        input.max = "100000000";
        input.step = "any";
        input.style = "width: 84px"
        input.value = Math.round(resourceValues[i].value * 100) / 100;
        valueCell.appendChild(input);
    }
}

function getDefaultResourceValue() {
    var resourceValueArray = [];
    var availableResources = getAvailableResourceIndeces();
    for (let i = 0; i < availableResources.length; i++) {
        index = availableResources[i];
        iValue = resourceValueMultiplier * materials[index].relativeNeed / materials[index].relativeNodeAmount;
        resourceValueArray.push(
            {
                name: materials[index].name,
                materialIndex: index,
                value: iValue
            }
        );
    }
    return resourceValueArray;
}

function instantiateNeededResourcesTable() {
    var table = document.getElementById("neededResourcesTable");
    table.innerHTML = "";
    for (let i = 0; i < availableResources.length; i++) {
        let row = table.insertRow();
        let resourceName = row.insertCell(0);
        resourceName.innerHTML = materials[availableResources[i]].name;
        resourceName.contentEditable = false;
        let amount = row.insertCell(1);
        amount.innerHTML = 0;
        amount.contentEditable = false;
    }
}

function fillNeededResourcesTable() {
    instantiateNeededResourcesTable();
    //
    var table = document.getElementById("neededResourcesTable");
    for (let i = 0; i < neededResourcesAmounts.length; i++) {
        for (let j = 0; j < availableResources.length; j++) {
            if (neededResourcesAmounts[i].materialIndex == availableResources[j]) {
                let amountCell = table.rows[j].cells[1];
                amountCell.innerHTML = (Math.round(neededResourcesAmounts[i].quantity * 100) / 100) + "/min";
            }
        }
    }
}

function switchKeepInLineWithFollowingCraftingSteps() {
    keepInLineWithFollowingCraftingSteps = !keepInLineWithFollowingCraftingSteps;
    fillCraftingTree();
}